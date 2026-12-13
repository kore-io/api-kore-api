import { Injectable } from '@nestjs/common';
import { type AlertType, Prisma } from '@/generated/prisma/client';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  BLOCKABLE_PAYOUT_STATUSES,
  newCommission,
} from '@/modules/billing/domain/payouts/commission';
import {
  partAvailableAt,
  splitCommission,
} from '@/modules/billing/domain/payouts/commission-parts';
import {
  CARD_INSTALLMENT_DAYS,
  LATE_INSTALLMENT_ENTITY,
  type PaymentInstallment,
} from '@/modules/billing/domain/payments/payment-installments';
import type {
  BillingRecipient,
  LedgerLogEntry,
  LedgerPayment,
  LedgerWedding,
  PaymentLedger,
} from '@/modules/billing/application/ports/payment-ledger.port';

const day = (value: Date | null): string | null => value?.toISOString().slice(0, 10) ?? null;
const DAY_MS = 24 * 60 * 60_000;

const firstName = (value: string | null | undefined): string =>
  (value ?? '').trim().split(/\s+/)[0] ?? '';

/**
 * As escritas do dinheiro pelo worker, na transação corrente da
 * BackofficeTransaction (kore_backoffice, fora da RLS por casamento).
 */
@Injectable()
export class PrismaPaymentLedger implements PaymentLedger {
  constructor(private readonly transaction: BackofficeTransaction) {}

  private db(): Prisma.TransactionClient {
    return this.transaction.client();
  }

  async lock({ paymentId }: { paymentId: string }) {
    const target = await this.db().payment.findUnique({
      where: { id: paymentId },
      select: { weddingId: true },
    });
    if (!target) return null;
    // A ordem única de trava (RN18): Wedding antes de Payment.
    const [wedding] = await this.db().$queryRaw<
      {
        id: string;
        status: string;
        blockedAt: Date | null;
        deletionScheduledFor: Date | null;
        publishedAt: Date | null;
        timezone: string | null;
        eventDate: Date | null;
        endDate: Date | null;
        paidThrough: Date | null;
      }[]
    >`
      SELECT id, status::text AS status, blocked_at AS "blockedAt",
             end_date AS "endDate", paid_through AS "paidThrough",
             deletion_scheduled_for AS "deletionScheduledFor", published_at AS "publishedAt",
             timezone, event_date AS "eventDate"
      FROM weddings WHERE id = ${target.weddingId}::uuid FOR UPDATE`;
    await this.db().$queryRaw`SELECT 1 FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
    const payment = await this.db().payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: {
        id: true,
        weddingId: true,
        kind: true,
        status: true,
        method: true,
        installments: true,
        amountCents: true,
        periodStart: true,
        periodEnd: true,
        paidAt: true,
        appliedAt: true,
        createdByUserId: true,
        gatewayPaymentId: true,
        shortCode: true,
        dueAt: true,
        underReviewAt: true,
        createdAt: true,
        cardLast4: true,
        refundOrigin: true,
        refundRequestedAt: true,
        refundAttempts: true,
        refundLastError: true,
        refundFailedAt: true,
        disputedAt: true,
        disputeResolvedAt: true,
      },
    });
    const ledgerWedding: LedgerWedding = {
      ...wedding,
      deletionScheduledFor: day(wedding.deletionScheduledFor),
      eventDate: day(wedding.eventDate),
      endDate: day(wedding.endDate),
      paidThrough: day(wedding.paidThrough),
    };
    const ledgerPayment: LedgerPayment = {
      ...payment,
      periodStart: day(payment.periodStart) ?? '',
      periodEnd: day(payment.periodEnd) ?? '',
    };
    return { wedding: ledgerWedding, payment: ledgerPayment };
  }

  async otherPublicationApplied({
    weddingId,
    paymentId,
  }: {
    weddingId: string;
    paymentId: string;
  }): Promise<boolean> {
    const other = await this.db().payment.findFirst({
      where: {
        weddingId,
        kind: 'publication',
        id: { not: paymentId },
        status: { in: ['paid', 'refund_requested', 'disputed'] },
        appliedAt: { not: null },
      },
      select: { id: true },
    });
    return other !== null;
  }

  async markPaid(input: {
    paymentId: string;
    paidAt: Date;
    chargedCents: number;
    feeCents: number | null;
    netCents: number | null;
    gatewayPaymentId: string;
    cardLast4: string | null;
  }): Promise<void> {
    await this.db().payment.update({
      where: { id: input.paymentId },
      data: {
        status: 'paid',
        paidAt: input.paidAt,
        gatewayChargedCents: input.chargedCents,
        gatewayFeeCents: input.feeCents,
        netCents: input.netCents,
        gatewayPaymentId: input.gatewayPaymentId,
        ...(input.cardLast4 ? { cardLast4: input.cardLast4 } : {}),
        failureReason: null,
      },
    });
  }

  async recordInstallments({
    paymentId,
    installments,
    now,
  }: {
    paymentId: string;
    installments: PaymentInstallment[];
    now: Date;
  }): Promise<void> {
    for (const { number, expectedAt, receivedAt } of installments)
      await this.db().$executeRaw`
        INSERT INTO payment_installments AS i
          (payment_id, installment_number, created_at, updated_at, expected_at, received_at)
        VALUES (${paymentId}::uuid, ${number}, ${now}, ${now}, ${expectedAt}, ${receivedAt})
        ON CONFLICT (payment_id, installment_number) DO UPDATE
        SET expected_at = EXCLUDED.expected_at, received_at = EXCLUDED.received_at,
            updated_at = EXCLUDED.updated_at
        WHERE i.received_at IS NULL
          AND (EXCLUDED.received_at IS NOT NULL OR i.expected_at <> EXCLUDED.expected_at)`;
    await this.followInstallments({ paymentId, now });
  }

  /**
   * As partes da comissão seguem as parcelas, em qualquer estado delas (decisão 524(1)): a
   * entrada é gravada uma vez, e a previsão acompanha o gateway até lá. Quem libera é a rotina.
   */
  private async followInstallments({
    paymentId,
    now,
  }: {
    paymentId: string;
    now: Date;
  }): Promise<void> {
    const behind = Prisma.sql`
      FROM payments p, payment_installments i
      WHERE c.payment_id = ${paymentId}::uuid AND p.id = c.payment_id AND i.payment_id = p.id
        AND i.installment_number = p.installments - c.installment_count + c.installment_number
        AND c.received_at IS NULL AND c.hold_until IS NOT NULL
        AND (i.received_at IS NOT NULL
             OR c.available_at <> GREATEST(c.hold_until, i.expected_at))`;
    const [{ any }] = await this.db().$queryRaw<{ any: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM commissions c, LATERAL (SELECT 1 ${behind}) changed) AS any`;
    if (!any) return;
    // A trava da cadeia só quando há o que mudar (G2): o reenvio do gateway é frequente.
    await this.lockCommissionChain({ paymentId });
    await this.db().$executeRaw`
      UPDATE commissions c
      SET received_at = i.received_at,
          available_at = GREATEST(c.hold_until, COALESCE(i.received_at, i.expected_at)),
          updated_at = ${now}
      ${behind}`;
  }

  installments({ paymentId }: { paymentId: string }): Promise<PaymentInstallment[]> {
    return this.db().paymentInstallment.findMany({
      where: { paymentId },
      orderBy: { number: 'asc' },
      select: { number: true, expectedAt: true, receivedAt: true },
    });
  }

  async resolveLateInstallments({
    paymentId,
    now,
  }: {
    paymentId: string;
    now: Date;
  }): Promise<void> {
    const resolved = await this.db().$queryRaw<
      { id: string; wedding_id: string | null; installment: number }[]
    >`
      UPDATE alerts a SET status = 'resolved', resolved_at = ${now}
      FROM payment_installments i, payments p
      WHERE i.payment_id = ${paymentId}::uuid AND p.id = i.payment_id
        AND (i.received_at IS NOT NULL OR p.status = 'refunded')
        AND a.type = 'installment_late' AND a.entity_type = ${LATE_INSTALLMENT_ENTITY}
        AND a.entity_id = i.payment_id::text || ':' || i.installment_number
        AND a.status = 'open'
      RETURNING a.id::text AS id, a.wedding_id::text AS wedding_id,
                i.installment_number::int AS installment`;
    if (resolved.length === 0) return;
    await this.db().applicationLog.createMany({
      data: resolved.map(({ id, wedding_id: weddingId, installment }) => ({
        createdAt: now,
        action: 'alert.resolved',
        actorKind: 'system' as const,
        entityType: 'alert',
        entityId: id,
        weddingId,
        data: { type: 'installment_late', paymentId, installment },
      })),
    });
  }

  async markApplied({ paymentId, now }: { paymentId: string; now: Date }): Promise<void> {
    await this.db().payment.update({ where: { id: paymentId }, data: { appliedAt: now } });
  }

  async recordPixCode({
    paymentId,
    gatewayPaymentId,
    pixCopyPaste,
    dueAt,
  }: {
    paymentId: string;
    gatewayPaymentId: string;
    pixCopyPaste: string;
    dueAt: Date | null;
  }): Promise<boolean> {
    const { count } = await this.db().payment.updateMany({
      where: {
        id: paymentId,
        status: 'pending',
        method: 'pix',
        pixCopyPaste: null,
        // Nunca troca o id de outra cobrança já gravada.
        OR: [{ gatewayPaymentId: null }, { gatewayPaymentId }],
      },
      data: { gatewayPaymentId, pixCopyPaste, dueAt },
    });
    return count > 0;
  }

  async markFailed({
    paymentId,
    reason,
    gatewayPaymentId,
  }: {
    paymentId: string;
    reason: string;
    gatewayPaymentId: string;
  }): Promise<void> {
    await this.db().payment.updateMany({
      where: { id: paymentId, status: 'pending' },
      data: { status: 'failed', failureReason: reason, gatewayPaymentId },
    });
  }

  async markCanceled({
    paymentId,
    now,
    pixReturned = false,
  }: {
    paymentId: string;
    now: Date;
    pixReturned?: boolean;
  }): Promise<void> {
    await this.db().payment.updateMany({
      where: { id: paymentId, status: 'pending' },
      data: { status: 'canceled', canceledAt: now, ...(pixReturned ? { pixReturnedAt: now } : {}) },
    });
  }

  async setUnderReview({
    paymentId,
    since,
  }: {
    paymentId: string;
    since: Date | null;
  }): Promise<void> {
    await this.db().payment.updateMany({
      where: { id: paymentId, status: 'pending' },
      data: { underReviewAt: since },
    });
  }

  async publish({
    weddingId,
    endDate,
    publishedByUserId,
    now,
  }: {
    weddingId: string;
    endDate: string;
    publishedByUserId: string | null;
    now: Date;
  }): Promise<void> {
    const end = new Date(`${endDate}T00:00:00Z`);
    // publishedAt só na primeira vez; a carência lê a endDate (decisão 230, D11).
    await this.db().$executeRaw`
      UPDATE weddings
      SET status = 'published', published_at = COALESCE(published_at, ${now}),
          end_date = ${end}, paid_through = ${end}, publication_source = 'payment',
          published_by_user_id = ${publishedByUserId}::uuid, updated_at = ${now}
      WHERE id = ${weddingId}::uuid AND status = 'draft'`;
  }

  async extend({
    weddingId,
    paymentId,
    endDate,
    now,
  }: {
    weddingId: string;
    paymentId: string;
    endDate: string;
    now: Date;
  }): Promise<void> {
    const end = new Date(`${endDate}T00:00:00Z`);
    // As datas de antes, na confirmação (Pagamentos e arrependimento RN03; B3-5).
    await this.db().$executeRaw`
      UPDATE payments p
      SET previous_end_date = w.end_date, previous_paid_through = w.paid_through
      FROM weddings w
      WHERE p.id = ${paymentId}::uuid AND w.id = p.wedding_id`;
    await this.db().$executeRaw`
      UPDATE weddings
      SET end_date = ${end}, paid_through = ${end},
          status = CASE
            WHEN status = 'grace' AND event_date >= (${now}::timestamptz AT TIME ZONE
                   coalesce(timezone, 'America/Sao_Paulo'))::date THEN 'published'::wedding_status
            WHEN status IN ('grace', 'expired') THEN 'post_event'::wedding_status
            ELSE status END,
          grace_until = NULL, expired_at = NULL, purge_at = NULL, purge_notice_sent_at = NULL,
          updated_at = ${now}
      WHERE id = ${weddingId}::uuid`;
  }

  async billingRecipients({ weddingId }: { weddingId: string }): Promise<BillingRecipient[]> {
    const owners = await this.db().membership.findMany({
      where: { weddingId, role: 'owner', removedAt: null, user: { status: 'active' } },
      select: {
        userId: true,
        user: {
          select: {
            email: true,
            name: true,
            partners: { where: { weddingId }, select: { displayName: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    return owners.flatMap(({ userId, user }) =>
      user.email
        ? [
            {
              userId,
              email: user.email,
              firstName: firstName(user.partners[0]?.displayName ?? user.name),
            },
          ]
        : [],
    );
  }

  async partnerNames({ weddingId }: { weddingId: string }): Promise<[string, string]> {
    const partners = await this.db().partner.findMany({
      where: { weddingId },
      orderBy: { slot: 'asc' },
      select: { displayName: true },
    });
    return [firstName(partners[0]?.displayName), firstName(partners[1]?.displayName)];
  }

  async notifyBilling({
    weddingId,
    paymentId,
    event,
    userIds,
    payload,
    now,
  }: {
    weddingId: string;
    paymentId: string;
    event: 'payment_confirmed' | 'refund_completed';
    userIds: string[];
    payload: Record<string, unknown>;
    now: Date;
  }): Promise<void> {
    if (userIds.length === 0) return;
    await this.db().notification.createMany({
      data: userIds.map((userId) => ({
        id: uuidV7({ now: now.getTime() }),
        userId,
        weddingId,
        type: 'billing' as const,
        groupKey:
          event === 'payment_confirmed' ? `billing:${paymentId}` : `billing:${paymentId}:refund`,
        payload: [payload] as Prisma.InputJsonValue,
        createdAt: now,
        updatedAt: now,
      })),
      skipDuplicates: true,
    });
  }

  async notifyEndDateNotice({
    weddingId,
    notice,
    endDate,
    userIds,
    payload,
    now,
  }: {
    weddingId: string;
    notice: 'end_date_in_7_days' | 'grace_day_1' | 'grace_day_5' | 'expired';
    endDate: string;
    userIds: string[];
    payload: Record<string, unknown>;
    now: Date;
  }): Promise<void> {
    if (userIds.length === 0) return;
    await this.db().notification.createMany({
      data: userIds.map((userId) => ({
        id: uuidV7({ now: now.getTime() }),
        userId,
        weddingId,
        type: 'billing' as const,
        groupKey: `billing:${notice}:${endDate}`,
        payload: [payload] as Prisma.InputJsonValue,
        createdAt: now,
        updatedAt: now,
      })),
      skipDuplicates: true,
    });
  }

  async notifyWeddingPublished({
    weddingId,
    now,
  }: {
    weddingId: string;
    now: Date;
  }): Promise<void> {
    // No máximo 2 pessoas: a indicadora e a cerimonialista colaboradora.
    const ids = [uuidV7({ now: now.getTime() }), uuidV7({ now: now.getTime() })];
    await this.db().$queryRaw`
      SELECT notify_wedding_published_for(${weddingId}::uuid, ${ids}::uuid[])`;
  }

  async requestAutomaticRefund({ paymentId, now }: { paymentId: string; now: Date }) {
    await this.db().payment.updateMany({
      where: { id: paymentId, status: 'paid', appliedAt: null },
      data: { status: 'refund_requested', refundOrigin: 'automatic', refundRequestedAt: now },
    });
  }

  async countRefundAttempt({ paymentId }: { paymentId: string }): Promise<number> {
    const updated = await this.db().payment.update({
      where: { id: paymentId },
      data: { refundAttempts: { increment: 1 }, refundLastError: null },
      select: { refundAttempts: true },
    });
    return updated.refundAttempts;
  }

  async recordRefundFailure({
    paymentId,
    error,
    gaveUp,
    now,
  }: {
    paymentId: string;
    error: string;
    gaveUp: boolean;
    now: Date;
  }) {
    await this.db().payment.update({
      where: { id: paymentId },
      data: { refundLastError: error.slice(0, 500), ...(gaveUp ? { refundFailedAt: now } : {}) },
    });
  }

  async markRefunded({ paymentId, now }: { paymentId: string; now: Date }) {
    await this.db().payment.updateMany({
      where: { id: paymentId, status: 'refund_requested' },
      data: { status: 'refunded', refundedAt: now },
    });
  }

  sameRefundRequest({
    weddingId,
    refundRequestedAt,
  }: {
    weddingId: string;
    refundRequestedAt: Date;
  }) {
    return this.db().payment.findMany({
      where: { weddingId, refundRequestedAt },
      orderBy: { periodStart: 'asc' },
      select: { id: true, shortCode: true },
    });
  }

  async markDisputed({
    paymentId,
    now,
    deadline,
    keepStatus,
  }: {
    paymentId: string;
    now: Date;
    deadline: string | null;
    keepStatus: boolean;
  }) {
    await this.db().payment.update({
      where: { id: paymentId },
      data: {
        ...(keepStatus ? {} : { status: 'disputed' as const }),
        disputedAt: now,
        disputeDeadline: deadline ? new Date(`${deadline}T00:00:00Z`) : null,
        disputeResolvedAt: null,
      },
    });
  }

  async markDisputeWon({ paymentId, now }: { paymentId: string; now: Date }) {
    await this.db().payment.updateMany({
      where: { id: paymentId, status: 'disputed' },
      data: { status: 'paid', disputeResolvedAt: now },
    });
  }

  async markDisputeLost({ paymentId, now }: { paymentId: string; now: Date }) {
    await this.db().payment.updateMany({
      where: { id: paymentId, status: { in: ['disputed', 'paid'] } },
      data: {
        status: 'refunded',
        refundOrigin: 'chargeback',
        refundedAt: now,
        disputeResolvedAt: now,
      },
    });
    // O estorno já pedido que o banco devolveu pela contestação: refunded,
    // com a origem do pedido (o job de estorno para, sem estornar duas vezes).
    await this.db().payment.updateMany({
      where: { id: paymentId, status: 'refund_requested' },
      data: { status: 'refunded', refundedAt: now, disputeResolvedAt: now },
    });
  }

  async recordBillingNotice({
    weddingId,
    notice,
    endDate,
    now,
  }: {
    weddingId: string;
    notice: 'end_date_in_7_days' | 'grace_day_1' | 'grace_day_5' | 'expired';
    endDate: string;
    now: Date;
  }): Promise<boolean> {
    const rows = await this.db().$queryRaw<{ id: string }[]>`
      INSERT INTO billing_notice_logs (id, wedding_id, notice, end_date, sent_at)
      VALUES (${uuidV7({ now: now.getTime() })}::uuid, ${weddingId}::uuid,
              ${notice}::billing_notice, ${endDate}::date, ${now})
      ON CONFLICT (wedding_id, notice, end_date) DO NOTHING
      RETURNING id::text AS id`;
    return rows.length > 0;
  }

  async createCommission({
    weddingId,
    paymentId,
    now,
  }: {
    weddingId: string;
    paymentId: string;
    now: Date;
  }): Promise<void> {
    // A ordem única (RN18): o Wedding e o Payment já estão travados; agora o Referrer.
    const [row] = await this.db().$queryRaw<
      {
        referrerId: string;
        referrerStatus: 'active' | 'blocked' | 'inactive';
        ratePercent: number;
        referrerTaxIdHash: string | null;
      }[]
    >`
      SELECT r.id::text AS "referrerId", r.status::text AS "referrerStatus",
             r.rate_percent AS "ratePercent", r.tax_id_hash AS "referrerTaxIdHash"
      FROM weddings w JOIN referrers r ON r.id = w.referrer_id
      WHERE w.id = ${weddingId}::uuid
      FOR UPDATE OF r`;
    if (!row) return;
    const payment = await this.db().payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: {
        amountCents: true,
        installmentInterestCents: true,
        payerTaxIdHash: true,
        paidAt: true,
        method: true,
        installments: true,
        installmentRows: true,
        _count: { select: { commissions: true } },
      },
    });
    // Uma vez por pagamento (o Payment está travado): repetir não mistura divisões.
    if (payment._count.commissions > 0) return;
    const commission = newCommission({
      amountCents: payment.amountCents,
      installmentInterestCents: payment.installmentInterestCents,
      ratePercent: row.ratePercent,
      referrerStatus: row.referrerStatus,
      referrerTaxIdHash: row.referrerTaxIdHash,
      payerTaxIdHash: payment.payerTaxIdHash,
    });
    if (commission.kind === 'none') return;
    const settings = await this.db().referralSettings.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { commissionHoldDays: true },
    });
    const paidAt = payment.paidAt ?? now;
    const holdUntil = new Date(paidAt.getTime() + (settings?.commissionHoldDays ?? 30) * DAY_MS);
    const parts = splitCommission({
      amountCents: commission.amountCents,
      baseAmountCents: commission.baseAmountCents,
      installments: payment.installments,
    });
    await this.db().commission.createMany({
      data: parts.map(({ paymentInstallment, ...part }, index) => {
        // Sem notícia do gateway, a previsão é a regra do cartão: uma parcela a cada 32 dias.
        const installment = payment.installmentRows.find(
          ({ number }) => number === paymentInstallment,
        ) ?? {
          expectedAt:
            payment.method === 'pix'
              ? paidAt
              : new Date(paidAt.getTime() + paymentInstallment * CARD_INSTALLMENT_DAYS * DAY_MS),
          receivedAt: payment.method === 'pix' ? paidAt : null,
        };
        return {
          id: uuidV7({ now: now.getTime() + index }),
          referrerId: row.referrerId,
          weddingId,
          paymentId,
          ...part,
          ratePercent: row.ratePercent,
          status: commission.status,
          blockReason: commission.blockReason,
          holdUntil,
          availableAt: partAvailableAt({ holdUntil, installment }),
          receivedAt: installment.receivedAt,
        };
      }),
      skipDuplicates: true,
    });
  }

  /**
   * A ordem única das travas (Publicar e pagar RN18, G2; decisão 275): quem
   * chama já travou o Wedding e o Payment (o `lock`); antes de mexer na
   * comissão, o Referrer, o Payout e a Commission, como no Pagar, no Recusar e
   * no Liberar. Sem isso, o estorno e a contestação cruzavam com eles
   * (deadlock), e o Pagar podia somar uma comissão que estava sendo estornada.
   */
  private async lockCommissionChain({ paymentId }: { paymentId: string }): Promise<void> {
    await this.db().$queryRaw`
      SELECT 1 FROM referrers r
      WHERE r.id IN (SELECT c.referrer_id FROM commissions c WHERE c.payment_id = ${paymentId}::uuid)
      ORDER BY r.id FOR UPDATE`;
    await this.db().$queryRaw`
      SELECT 1 FROM payouts po
      WHERE po.id IN (SELECT c.payout_id FROM commissions c WHERE c.payment_id = ${paymentId}::uuid)
      ORDER BY po.id FOR UPDATE`;
    await this.db().$queryRaw`
      SELECT 1 FROM commissions c WHERE c.payment_id = ${paymentId}::uuid ORDER BY c.id FOR UPDATE`;
  }

  async holdCommission({ paymentId }: { paymentId: string; now: Date }): Promise<void> {
    await this.lockCommissionChain({ paymentId });
    await this.db().commission.updateMany({
      where: { paymentId, status: { in: ['pending', 'available'] } },
      data: { status: 'held' },
    });
  }

  async releaseCommission({ paymentId, now }: { paymentId: string; now: Date }): Promise<void> {
    await this.lockCommissionChain({ paymentId });
    // Decisão 286(b): com o casamento ainda bloqueado, a disputa ganha leva a
    // comissão a blocked/wedding_blocked (fora de repasse ou num repasse pedido
    // ou retido), e o repasse dela fica retido por commission_blocked, à espera
    // do Admin. O bloqueio do casamento trava o Referrer da comissão held
    // (PrismaWeddingBlocks), então o blocked_at lido aqui já é o final.
    // Decisão 296(3): a decisão do Admin prevalece. A comissão que ele
    // desbloqueou durante este bloqueio (290(4): held com a disputa aberta)
    // segue o desfecho normal; a 286(b) vale só para a que ele não decidiu.
    const blocked = await this.db().$queryRaw<{ payoutId: string | null }[]>`
      UPDATE commissions c
      SET status = 'blocked', block_reason = 'wedding_blocked', updated_at = ${now}
      WHERE c.payment_id = ${paymentId}::uuid AND c.status = 'held'
        AND EXISTS (
          SELECT 1 FROM weddings w
          WHERE w.id = c.wedding_id AND w.blocked_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM application_logs l
              WHERE l.action = 'commission.unblocked' AND l.entity_type = 'commission'
                AND l.entity_id = c.id::text AND l.created_at >= w.blocked_at))
        AND (c.payout_id IS NULL OR EXISTS (
          SELECT 1 FROM payouts p
          WHERE p.id = c.payout_id AND p.status::text IN (${Prisma.join([...BLOCKABLE_PAYOUT_STATUSES])})))
      RETURNING c.payout_id AS "payoutId"`;
    const payoutIds = blocked.flatMap(({ payoutId }) => (payoutId ? [payoutId] : []));
    if (payoutIds.length > 0)
      await this.db().payout.updateMany({
        where: { id: { in: payoutIds }, status: { in: [...BLOCKABLE_PAYOUT_STATUSES] } },
        data: { status: 'held', holdReason: 'commission_blocked' },
      });
    // Volta pelo availableAt (RN06): a data no fuso de São Paulo, como a liberação, e só com a
    // parcela recebida (decisão 524(1)).
    await this.db().$executeRaw`
      UPDATE commissions
      SET status = CASE
            WHEN received_at IS NOT NULL AND (available_at AT TIME ZONE 'America/Sao_Paulo')::date
                 <= (${now}::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date
              THEN 'available'::commission_status
            ELSE 'pending'::commission_status END,
          updated_at = ${now}
      WHERE payment_id = ${paymentId}::uuid AND status = 'held'`;
  }

  async reverseCommission({
    paymentId,
    now,
    reason,
  }: {
    paymentId: string;
    now: Date;
    reason: 'refund' | 'chargeback';
  }): Promise<{ parts: number }> {
    await this.lockCommissionChain({ paymentId });
    // Fora de repasse ou num repasse pedido ou retido (RN05): reversed; o
    // trigger payout_follows_commission retém o repasse (Repasse RN06 (a)).
    // A bloqueada também é estornada, e o motivo do bloqueio sai junto
    // (chk_commissions_block_reason: só a bloqueada tem motivo).
    await this.db().$executeRaw`
      UPDATE commissions c
      SET status = 'reversed', block_reason = NULL, reversed_at = ${now}, updated_at = ${now}
      WHERE c.payment_id = ${paymentId}::uuid
        AND c.status IN ('pending', 'available', 'blocked', 'held')
        AND (c.payout_id IS NULL OR EXISTS (
          SELECT 1 FROM payouts p WHERE p.id = c.payout_id AND p.status IN ('requested', 'held')))`;
    // Já paga (RN05): um ajuste negativo do mesmo valor, que abate o próximo
    // repasse; nunca dois para a mesma comissão.
    const paid = await this.db().commission.findMany({
      where: {
        paymentId,
        status: 'paid',
        adjustments: { none: { reason: { in: ['refund', 'chargeback'] } } },
      },
      select: { id: true, referrerId: true, amountCents: true },
    });
    if (paid.length > 0)
      await this.db().commissionAdjustment.createMany({
        data: paid.map((commission, index) => ({
          id: uuidV7({ now: now.getTime() + index }),
          createdAt: now,
          referrerId: commission.referrerId,
          commissionId: commission.id,
          amountCents: -commission.amountCents,
          reason,
        })),
      });
    return { parts: await this.db().commission.count({ where: { paymentId } }) };
  }

  async openAlert({
    type,
    weddingId,
    entityType,
    entityId,
    data,
  }: {
    type: AlertType;
    weddingId: string | null;
    entityType: string;
    entityId: string;
    data: Record<string, unknown>;
  }): Promise<void> {
    await this.db().$executeRaw`
      INSERT INTO alerts (id, type, wedding_id, entity_type, entity_id, data)
      VALUES (${uuidV7()}::uuid, ${type}::alert_type, ${weddingId}::uuid, ${entityType},
              ${entityId}, ${JSON.stringify(data)}::jsonb)
      ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open' DO NOTHING`;
  }

  async log({ entry }: { entry: LedgerLogEntry }): Promise<void> {
    await this.db().applicationLog.createMany({
      data: [
        {
          actorKind: 'system',
          action: entry.action,
          weddingId: entry.weddingId,
          entityType: entry.entityType,
          entityId: entry.entityId,
          data: entry.data as Prisma.InputJsonValue | undefined,
        },
      ],
    });
  }
}
