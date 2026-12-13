import { Injectable } from '@nestjs/common';
import type { Prisma } from '@/generated/prisma/client';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import type {
  ClosingCheckRow,
  PayoutAdminStore,
  PayoutQueueRow,
  PayoutQueueTab,
  RejectResult,
  ReleaseResult,
} from '@/modules/billing/application/ports/payout-admin.store.port';
import {
  canRetryPayout,
  heldBy,
  isReleasableCommission,
  releaseAmountCents,
  releaseBlockReason,
  releaseRefusal,
} from '@/modules/billing/domain/payouts/payout-release';

const PAGE_SIZE = 50;
const TAB_STATUSES: Record<PayoutQueueTab, Prisma.PayoutWhereInput['status']> = {
  // O em processamento fica em Solicitados, com o Tentar o Pix de novo.
  requested: { in: ['requested', 'processing'] },
  held: 'held',
  history: { in: ['paid', 'rejected'] },
};

const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] ?? '';

/** As partes presas de um pagamento no mesmo estado são uma linha na fila (decisão 524). */
function joinHeldParts<
  T extends { paymentId: string; status: string; blockReason: string | null; amountCents: number },
>(parts: readonly T[]): T[] {
  const joined = new Map<string, T>();
  for (const part of parts) {
    const key = [part.paymentId, part.status, part.blockReason].join(':');
    const line = joined.get(key);
    joined.set(
      key,
      line ? { ...line, amountCents: line.amountCents + part.amountCents } : { ...part },
    );
  }
  return [...joined.values()];
}

/** Na transação corrente da BackofficeTransaction (kore_backoffice). */
@Injectable()
export class PrismaPayoutAdminStore implements PayoutAdminStore {
  constructor(private readonly transaction: BackofficeTransaction) {}

  private db() {
    return this.transaction.client();
  }

  async queue({
    tab,
    referrerId,
    page,
    now,
  }: {
    tab: PayoutQueueTab;
    referrerId?: string;
    page: number;
    now: Date;
  }) {
    const where: Prisma.PayoutWhereInput = {
      status: TAB_STATUSES[tab],
      ...(referrerId ? { referrerId } : {}),
    };
    const [total, payouts] = await Promise.all([
      this.db().payout.count({ where }),
      this.db().payout.findMany({
        where,
        orderBy: [{ requestedAt: tab === 'history' ? 'desc' : 'asc' }, { id: 'asc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true,
          status: true,
          amountCents: true,
          pixKeyMasked: true,
          pixKey: { select: { keyType: true } },
          requestedAt: true,
          holdReason: true,
          processingAt: true,
          lastError: true,
          paidAt: true,
          rejectedAt: true,
          rejectReason: true,
          isClosing: true,
          referrer: {
            select: {
              id: true,
              kind: true,
              status: true,
              user: { select: { name: true, status: true } },
              pixKeys: {
                where: { status: 'pending_activation' },
                select: { activeFrom: true },
                take: 1,
              },
            },
          },
          commissions: {
            select: {
              amountCents: true,
              status: true,
              blockReason: true,
              paymentId: true,
              payment: { select: { status: true } },
              wedding: {
                select: { partners: { orderBy: { slot: 'asc' }, select: { displayName: true } } },
              },
            },
          },
          adjustments: { select: { amountCents: true } },
        },
      }),
    ]);
    const [minimumCents, failed] = await Promise.all([
      this.minimumCents(),
      this.db().alert.findMany({
        where: {
          type: 'payout_failed',
          status: 'open',
          entityType: 'payout',
          entityId: { in: payouts.map((payout) => payout.id) },
        },
        select: { entityId: true },
      }),
    ]);
    const failedIds = new Set(failed.map((alert) => alert.entityId));
    const items: PayoutQueueRow[] = payouts.map((payout) => {
      const amounts = {
        commissions: payout.commissions,
        adjustmentsCents: payout.adjustments.reduce((sum, a) => sum + a.amountCents, 0),
      };
      const refusal =
        payout.status === 'held'
          ? releaseRefusal({
              ...amounts,
              referrerStatus: payout.referrer.status,
              closing: payout.isClosing,
              pendingPixKey: payout.referrer.pixKeys.length > 0,
              minimumCents,
            })
          : null;
      return {
        id: payout.id,
        status: payout.status,
        closing: payout.isClosing,
        referrer: {
          id: payout.referrer.id,
          kind: payout.referrer.kind,
          name: payout.referrer.user.name ?? '',
          accountDeleted: payout.referrer.user.status === 'deleted',
        },
        amountCents: payout.amountCents,
        pixKeyMasked: payout.pixKeyMasked,
        pixKeyType: payout.pixKey.keyType,
        // Nada grava o receiptKey ainda (424(1)).
        receiptUrl: null,
        requestedAt: payout.requestedAt,
        holdReason: payout.holdReason,
        heldCommissions: joinHeldParts(
          payout.commissions.filter(
            (c) => !isReleasableCommission(c.status) && c.status !== 'paid',
          ),
        ).map((c) => ({
          coupleNames: c.wedding.partners.length
            ? c.wedding.partners.map((p) => firstName(p.displayName)).join(' & ')
            : null,
          amountCents: c.amountCents,
          status: c.status,
          blockReason: c.blockReason,
          heldBy: heldBy(c.payment.status),
        })),
        pixKeyActiveFrom: payout.referrer.pixKeys[0]?.activeFrom ?? null,
        releaseAmountCents: payout.status === 'held' ? releaseAmountCents(amounts) : null,
        releaseBlock: refusal ? { reason: releaseBlockReason(refusal), minimumCents } : null,
        canRetry: canRetryPayout({
          status: payout.status,
          openFailedAlert: failedIds.has(payout.id),
        }),
        processingAt: payout.processingAt,
        lastError: payout.lastError,
        paidAt: payout.paidAt,
        rejectedAt: payout.rejectedAt,
        rejectReason: payout.rejectReason,
      };
    });
    return {
      items,
      total,
      pageSize: PAGE_SIZE,
      closingChecks: await this.closingChecks({ referrerId, now }),
    };
  }

  /** Quem saiu e espera o Admin: a conferência ou a chave (a mesma função da rotina). */
  private async closingChecks({
    referrerId,
    now,
  }: {
    referrerId?: string;
    now: Date;
  }): Promise<ClosingCheckRow[]> {
    const rows = await this.db().$queryRaw<
      {
        referrer_id: string;
        name: string | null;
        account_deleted: boolean;
        state: ClosingCheckRow['state'];
        reason: ClosingCheckRow['reason'];
        balance_cents: number;
        since: Date;
      }[]
    >`SELECT r.id::text AS referrer_id, u.name, (u.status = 'deleted') AS account_deleted,
             s.state, s.reason, s.balance_cents,
             COALESCE(s.since, r.closing_held_since, r.deactivated_at, ${now}::timestamptz) AS since
      FROM referrers r
      JOIN users u ON u.id = r.user_id
      CROSS JOIN LATERAL referrer_closing_state(r.id, ${now}::timestamptz) s
      WHERE r.status = 'inactive' AND s.state IN ('checking', 'no_pix_key')
        AND (${referrerId ?? null}::uuid IS NULL OR r.id = ${referrerId ?? null}::uuid)
      ORDER BY 7, r.id`;
    return rows.map((row) => ({
      referrerId: row.referrer_id,
      name: row.account_deleted ? null : row.name,
      accountDeleted: row.account_deleted,
      state: row.state,
      reason: row.state === 'checking' ? row.reason : null,
      balanceCents: row.balance_cents,
      since: row.since,
    }));
  }

  private async minimumCents(): Promise<number> {
    const settings = await this.db().referralSettings.findFirstOrThrow({
      select: { payoutMinCents: true },
    });
    return settings.payoutMinCents;
  }

  /** Referrer → Payout (RN18); nulo sem o repasse. */
  private async lock(payoutId: string) {
    const target = await this.db().payout.findUnique({
      where: { id: payoutId },
      select: { referrerId: true },
    });
    if (!target) return null;
    const [referrer] = await this.db().$queryRaw<{ userId: string; status: string }[]>`
      SELECT user_id::text AS "userId", status::text AS status FROM referrers
      WHERE id = ${target.referrerId}::uuid FOR UPDATE`;
    const [payout] = await this.db().$queryRaw<{ status: string; amountCents: number }[]>`
      SELECT status::text AS status, amount_cents AS "amountCents" FROM payouts
      WHERE id = ${payoutId}::uuid FOR UPDATE`;
    await this.db().$queryRaw`
      SELECT id FROM commissions WHERE payout_id = ${payoutId}::uuid ORDER BY id FOR UPDATE`;
    return { referrerId: target.referrerId, referrer, payout };
  }

  private async log({
    action,
    payoutId,
    byUserId,
    data,
    now,
  }: {
    action: string;
    payoutId: string;
    byUserId: string;
    data: Record<string, unknown>;
    now: Date;
  }) {
    await this.db().applicationLog.createMany({
      data: [
        {
          createdAt: now,
          action,
          actorKind: 'admin',
          actorUserId: byUserId,
          entityType: 'payout',
          entityId: payoutId,
          data: data as Prisma.InputJsonValue,
        },
      ],
    });
  }

  async reject({
    payoutId,
    byUserId,
    reason,
    now,
  }: {
    payoutId: string;
    byUserId: string;
    reason: string;
    now: Date;
  }): Promise<RejectResult> {
    const locked = await this.lock(payoutId);
    if (!locked) return { result: 'not_found' };
    if (!['requested', 'held'].includes(locked.payout.status))
      return { result: 'conflict', status: locked.payout.status };
    // As comissões e os ajustes voltam ao saldo; o recusado não conta para os 30 dias.
    await this.db().commission.updateMany({ where: { payoutId }, data: { payoutId: null } });
    await this.db().commissionAdjustment.updateMany({
      where: { payoutId },
      data: { payoutId: null },
    });
    await this.db().payout.update({
      where: { id: payoutId },
      data: { status: 'rejected', holdReason: null, rejectedAt: now, rejectReason: reason },
    });
    await this.log({
      action: 'payout.rejected',
      payoutId,
      byUserId,
      data: { amountCents: locked.payout.amountCents, reason },
      now,
    });
    return { result: 'rejected', referrerUserId: locked.referrer.userId };
  }

  async release({
    payoutId,
    byUserId,
    now,
  }: {
    payoutId: string;
    byUserId: string;
    now: Date;
  }): Promise<ReleaseResult> {
    const locked = await this.lock(payoutId);
    if (!locked) return { result: 'not_found' };
    const closing = (
      await this.db().payout.findUniqueOrThrow({
        where: { id: payoutId },
        select: { isClosing: true },
      })
    ).isClosing;
    if (locked.payout.status !== 'held')
      return { result: 'conflict', status: locked.payout.status };
    const pendingKey = await this.db().referrerPixKey.count({
      where: { referrerId: locked.referrerId, status: 'pending_activation' },
    });
    const commissions = await this.db().commission.findMany({
      where: { payoutId },
      select: { id: true, status: true, amountCents: true },
    });
    const adjustments = await this.db().commissionAdjustment.aggregate({
      where: { payoutId },
      _sum: { amountCents: true },
    });
    const amounts = { commissions, adjustmentsCents: adjustments._sum.amountCents ?? 0 };
    const refusal = releaseRefusal({
      ...amounts,
      referrerStatus: locked.referrer.status,
      closing,
      pendingPixKey: pendingKey > 0,
      minimumCents: await this.minimumCents(),
    });
    if (refusal) return refusal;
    const amountCents = releaseAmountCents(amounts);
    const kept = commissions.filter((c) => isReleasableCommission(c.status));
    // As estornadas e as bloqueadas saem do pedido; o valor é recalculado (RN09).
    const dropped = commissions.filter((c) => !kept.includes(c)).map((c) => c.id);
    if (dropped.length > 0)
      await this.db().commission.updateMany({
        where: { id: { in: dropped } },
        data: { payoutId: null },
      });
    await this.db().payout.update({
      where: { id: payoutId },
      // A retenção manual (o Cancelar da troca de e-mail) acaba aqui, com o Admin.
      data: { status: 'requested', holdReason: null, manualHold: false, amountCents },
    });
    await this.log({
      action: 'payout.released',
      payoutId,
      byUserId,
      data: { amountCentsBefore: locked.payout.amountCents, amountCentsAfter: amountCents },
      now,
    });
    return { result: 'released', amountCents };
  }
}
