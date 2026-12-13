import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import {
  coupleNames,
  type InvitationPartner,
} from '@/modules/access/domain/invitations/invitation-acceptance';
import type {
  AccountDeletionHold,
  AccountDeletionPreviewData,
  AccountDeletionPreviewReader,
  AccountDeletionPreviewWedding,
  AccountDeletionRefundOffer,
} from '@/modules/billing/application/ports/account-deletion-preview.reader.port';

const day = (value: Date | null): string | null => value?.toISOString().slice(0, 10) ?? null;

/** Na transação da requisição, com a RLS (kore_app). */
@Injectable()
export class PrismaAccountDeletionPreviewReader implements AccountDeletionPreviewReader {
  constructor(private readonly tenant: TenantTransaction) {}

  async read({ userId, now }: { userId: string; now: Date }): Promise<AccountDeletionPreviewData> {
    const db = this.tenant.client();
    const account = await db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { platformRole: true },
    });
    const owned = await db.membership.findMany({
      where: { userId, role: 'owner', removedAt: null },
      select: { weddingId: true },
    });
    const ownerless = await db.$queryRaw<{ id: string }[]>`
      SELECT planner_ownerless_wedding_ids()::text AS id`;
    const collaborating = await db.membership.findMany({
      where: { userId, role: 'collaborator', removedAt: null },
      select: { weddingId: true },
    });
    const ownedIds = new Set(owned.map((membership) => membership.weddingId));
    const ownerlessIds = new Set(ownerless.map((row) => row.id));
    const weddings = await db.wedding.findMany({
      where: { id: { in: [...ownedIds, ...ownerlessIds] }, status: { not: 'purged' } },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        eventDate: true,
        deletionScheduledFor: true,
        blockedAt: true,
        partners: { select: { slot: true, displayName: true, title: true, userId: true } },
      },
    });

    const items: AccountDeletionPreviewWedding[] = [];
    const holds: AccountDeletionHold[] = [];
    const refundOffers: AccountDeletionRefundOffer[] = [];
    for (const wedding of weddings) {
      const name = coupleNames({ partners: wedding.partners as InvitationPartner[] });
      const isOwnerless = !ownedIds.has(wedding.id);
      const [{ requested }] = await db.$queryRaw<{ requested: boolean | null }[]>`
        SELECT wedding_other_owner_deletion(${wedding.id}::uuid) AS requested`;
      const otherOwnerRequested = requested ?? false;
      const otherOwners = isOwnerless
        ? 0
        : await db.membership.count({
            where: {
              weddingId: wedding.id,
              role: 'owner',
              removedAt: null,
              userId: { not: userId },
            },
          });
      // Fica com quem tem outro dono que também não pediu para sair.
      const outcome = otherOwners > 0 && !otherOwnerRequested ? 'kept' : 'deleted';
      items.push({
        weddingId: wedding.id,
        name,
        eventDate: day(wedding.eventDate),
        outcome,
        ownerless: isOwnerless,
        deletionDate: outcome === 'kept' ? null : day(wedding.deletionScheduledFor),
        otherOwnerRequested,
      });
      if (outcome === 'kept') continue;
      if (wedding.blockedAt)
        holds.push({ kind: 'wedding_blocked', weddingName: name, until: null });
      const money = await this.money({ weddingId: wedding.id, now });
      if (money.window)
        refundOffers.push({
          weddingId: wedding.id,
          weddingName: name,
          paymentId: money.window.paymentId,
          until: money.window.until,
        });
      if (money.window)
        holds.push({ kind: 'refund_window', weddingName: name, until: money.window.until });
      if (money.refundInProgress)
        holds.push({ kind: 'refund_in_progress', weddingName: name, until: null });
      if (money.disputed) holds.push({ kind: 'dispute', weddingName: name, until: null });
    }

    // Os em que ela só colabora continuam com o casal (501(7)): nada deles trava a conta dela, e
    // o pedido de um dono é dado de outra pessoa. O que o casal já pôs em exclusão não continua,
    // e fica fora da lista.
    const continuing = await db.wedding.findMany({
      where: {
        id: {
          in: collaborating
            .map((membership) => membership.weddingId)
            .filter((id) => !ownedIds.has(id) && !ownerlessIds.has(id)),
        },
        status: { not: 'purged' },
        deletionScheduledFor: null,
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        eventDate: true,
        partners: { select: { slot: true, displayName: true, title: true, userId: true } },
      },
    });
    for (const wedding of continuing)
      items.push({
        weddingId: wedding.id,
        name: coupleNames({ partners: wedding.partners as InvitationPartner[] }),
        eventDate: day(wedding.eventDate),
        outcome: 'kept',
        ownerless: false,
        deletionDate: null,
        otherOwnerRequested: false,
      });

    const payout = await this.payout({ userId, now });
    if (payout.processing)
      holds.push({ kind: 'payout_processing', weddingName: null, until: null });
    const candidates = await db.$queryRaw<
      { user_id: string; name: string | null; email: string }[]
    >`
      SELECT user_id::text AS user_id, name, email FROM account_deletion_successor_candidates()`;
    return {
      platformRole: account.platformRole,
      weddings: items,
      holds,
      refundOffers,
      payout: payout.view,
      successorCandidates: candidates.map((row) => ({
        userId: row.user_id,
        name: row.name,
        email: row.email,
      })),
    };
  }

  /** O prazo de desistir é o da cobrança: o mesmo recorte do Desistir (RN03; 345(1)). */
  private async money({ weddingId, now }: { weddingId: string; now: Date }) {
    const db = this.tenant.client();
    const windows = await db.$queryRaw<{ id: string; until: Date }[]>`
      SELECT p.id::text AS id,
             (((p.paid_at AT TIME ZONE COALESCE(w.timezone, 'America/Sao_Paulo'))::date + 8)
                ::timestamp AT TIME ZONE COALESCE(w.timezone, 'America/Sao_Paulo'))
               - interval '1 millisecond' AS until
      FROM payments p JOIN weddings w ON w.id = p.wedding_id
      WHERE p.wedding_id = ${weddingId}::uuid AND p.status = 'paid'
        AND p.applied_at IS NOT NULL AND p.paid_at IS NOT NULL
        AND (p.kind = 'publication' OR (
          NOT EXISTS (
            SELECT 1 FROM payments e
            WHERE e.wedding_id = p.wedding_id AND e.kind = 'extension' AND e.id <> p.id
              AND e.applied_at IS NOT NULL AND e.status IN ('paid', 'disputed')
              AND e.period_start > p.period_start)
          AND NOT wedding_courtesy_from(p.wedding_id, p.period_end)))
      ORDER BY 2 DESC LIMIT 1`;
    const open = windows.find((row) => row.until > now);
    const statuses = await db.payment.findMany({
      where: { weddingId, status: { in: ['refund_requested', 'disputed'] } },
      select: { status: true },
    });
    return {
      window: open ? { paymentId: open.id, until: open.until } : null,
      refundInProgress: statuses.some((payment) => payment.status === 'refund_requested'),
      disputed: statuses.some((payment) => payment.status === 'disputed'),
    };
  }

  /**
   * O saldo da pessoa indicadora (RN08; 475, A9 e A10): nulo sem saldo nem comissão. O
   * encerramento espera todas as comissões (RN15), então a data é a da última a liberar; a
   * retida, a bloqueada e a parcela atrasada (524(6)) não têm data para liberar, e a previsão
   * fica nula (496(1)).
   */
  private async payout({ userId, now }: { userId: string; now: Date }) {
    const db = this.tenant.client();
    // A RLS de `referrers` deixa ler as linhas de todos: o filtro é daqui.
    const referrer = await db.referrer.findUnique({
      where: { userId },
      select: { taxIdType: true },
    });
    if (!referrer) return { view: null, processing: false };
    // `awaits`: só espera a parcela do cartão, como a função do encerramento decide.
    const [sums] = await db.$queryRaw<
      {
        available: bigint | null;
        available_today: bigint | null;
        pending: bigint | null;
        installments: bigint | null;
        last_release: Date | null;
        blocked: boolean | null;
        held: boolean | null;
        late: boolean | null;
        others_open: boolean | null;
      }[]
    >`WITH parts AS (
        SELECT *, status = 'pending' AND received_at IS NULL
                    AND count(*) OVER (PARTITION BY payment_id) > 1 AS awaits
        FROM referrer_commissions())
      SELECT sum(amount_cents) FILTER (WHERE status = 'available' AND payout_id IS NULL) AS available,
             sum(amount_cents) FILTER (
               WHERE status = 'available' AND payout_id IS NULL
                 AND (available_at AT TIME ZONE 'America/Sao_Paulo')::date
                     <= (${now}::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date) AS available_today,
             sum(amount_cents) FILTER (WHERE status = 'pending') AS pending,
             sum(amount_cents) FILTER (WHERE awaits) AS installments,
             max(available_at) FILTER (WHERE status = 'pending') AS last_release,
             bool_or(status = 'blocked') AS blocked,
             bool_or(status = 'held') AS held,
             bool_or(status = 'pending' AND received_at IS NULL
                     AND (available_at AT TIME ZONE 'America/Sao_Paulo')::date
                         < (${now}::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date) AS late,
             bool_or(status IN ('pending', 'held', 'blocked') AND NOT awaits) AS others_open
      FROM parts`;
    const noDateReason = sums?.blocked
      ? ('blocked' as const)
      : sums?.held
        ? ('held' as const)
        : sums?.late
          ? ('late' as const)
          : null;
    const adjustments = await db.commissionAdjustment.aggregate({
      where: { payoutId: null },
      _sum: { amountCents: true },
    });
    const adjusted = adjustments._sum.amountCents ?? 0;
    const available = Number(sums?.available ?? 0) + adjusted;
    const pending = Number(sums?.pending ?? 0);
    const installments = Number(sums?.installments ?? 0);
    // A regra de `referrer_closing_state`, como se a saída fosse hoje: o primeiro repasse existe
    // com o que já estava disponível no dia, e só se o saldo, com os ajustes, for positivo.
    const twoPayouts =
      installments > 0 && available > 0 && Number(sums?.available_today ?? 0) + adjusted > 0;
    const processing = (await db.payout.count({ where: { status: 'processing' } })) > 0;
    const hasPixKey = (await db.referrerPixKey.count({ where: { status: 'active' } })) > 0;
    const hasBalance = available + pending !== 0;
    return {
      processing,
      view: hasBalance
        ? {
            balanceCents: available + pending,
            pendingCents: pending,
            expectedDate: noDateReason ? null : (sums?.last_release ?? null),
            noDateReason,
            installmentsCents: installments,
            twoPayouts,
            firstPayoutWaits: twoPayouts && (sums?.others_open ?? false),
            hasTaxId: referrer.taxIdType !== null,
            hasPixKey,
          }
        : null,
    };
  }
}
