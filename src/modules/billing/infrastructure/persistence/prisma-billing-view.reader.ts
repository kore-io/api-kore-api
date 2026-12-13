import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  BillingLifecycle,
  BillingMoneyView,
  BillingViewReader,
} from '@/modules/billing/application/ports/billing-view.reader.port';

const day = (value: Date | null): string | null => value?.toISOString().slice(0, 10) ?? null;

/** Na transação da requisição, com a RLS: os pagamentos só aparecem para o dono. */
@Injectable()
export class PrismaBillingViewReader implements BillingViewReader {
  constructor(private readonly tenant: TenantTransaction) {}

  async lifecycle({ weddingId }: { weddingId: string }): Promise<BillingLifecycle | null> {
    const wedding = await this.tenant.client().wedding.findUnique({
      where: { id: weddingId },
      select: {
        status: true,
        publishedAt: true,
        endDate: true,
        paidThrough: true,
        graceUntil: true,
        expiredAt: true,
        purgeAt: true,
        publicationSource: true,
      },
    });
    if (!wedding) return null;
    const [row] = await this.tenant.client().$queryRaw<{ awaiting: boolean | null }[]>`
      SELECT wedding_awaiting_payment(${weddingId}::uuid) AS awaiting`;
    return {
      status: wedding.status,
      publishedAt: wedding.publishedAt,
      endDate: day(wedding.endDate),
      paidThrough: day(wedding.paidThrough),
      graceUntil: day(wedding.graceUntil),
      expiredAt: day(wedding.expiredAt),
      purgeAt: day(wedding.purgeAt),
      publicationSource: wedding.publicationSource,
      awaitingPayment: row?.awaiting ?? false,
    };
  }

  async money({ weddingId, now }: { weddingId: string; now: Date }): Promise<BillingMoneyView> {
    const db = this.tenant.client();
    // O fim do prazo de desistir, no fuso do casamento: o mesmo cálculo e o
    // mesmo recorte da request_payment_refund e da trava do Excluir
    // (PrismaWeddingDeletionStore.moneyLocks): só nos pagos, dentro do prazo,
    // na publicação ou na última extensão, sem cortesia concedida depois
    // (Pagamentos e arrependimento RN03; decisão 345(1)). A cortesia vem pela
    // wedding_courtesy_from: o kore_app não lê courtesy_extensions.
    const windows = await db.$queryRaw<{ id: string; until: Date }[]>`
      SELECT p.id, (((p.paid_at AT TIME ZONE COALESCE(w.timezone, 'America/Sao_Paulo'))::date
                     + 8)::timestamp AT TIME ZONE COALESCE(w.timezone, 'America/Sao_Paulo'))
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
          AND NOT wedding_courtesy_from(p.wedding_id, p.period_end)))`;
    const refundable = new Map(
      windows.filter((row) => row.until > now).map((row) => [row.id, row.until]),
    );
    const [pending, applied, last] = await Promise.all([
      db.payment.findFirst({
        where: { weddingId, status: 'pending' },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          kind: true,
          method: true,
          periodEnd: true,
          amountCents: true,
          dueAt: true,
          pixCopyPaste: true,
          underReviewAt: true,
        },
      }),
      // O histórico (Pagamentos e arrependimento RN01; decisão 444(1)): os
      // aplicados, o Pendente e o Não aprovado (só o cartão recusado). O
      // canceled (Pix substituído ou vencido) e o recebido e não aplicado
      // (appliedAt nulo, só o Admin vê) não vêm.
      db.payment.findMany({
        where: {
          weddingId,
          OR: [
            { appliedAt: { not: null } },
            { status: 'pending' },
            { status: 'failed', method: 'card' },
          ],
        },
        select: {
          createdAt: true,
          id: true,
          kind: true,
          periodStart: true,
          periodEnd: true,
          monthsCovered: true,
          amountCents: true,
          method: true,
          installments: true,
          status: true,
          paidAt: true,
          disputeDeadline: true,
          previousEndDate: true,
        },
      }),
      db.payment.findFirst({
        where: { weddingId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          kind: true,
          status: true,
          periodEnd: true,
          amountCents: true,
          pixReturnedAt: true,
          wedding: { select: { status: true } },
          payerName: true,
          payerTaxIdLast4: true,
          payerTaxIdHash: true,
        },
      }),
    ]);
    return {
      pendingPayment: pending
        ? {
            paymentId: pending.id,
            kind: pending.kind,
            method: pending.method,
            endDate: day(pending.periodEnd) ?? '',
            amountCents: pending.amountCents,
            dueAt: pending.dueAt,
            pixCopyPaste: pending.pixCopyPaste,
            underReview: pending.underReviewAt !== null,
          }
        : null,
      // Some quando o casal cria outro pagamento, quando ele aparece pago (RN08), e na publicação também quando o
      // site já foi publicado de outro jeito (a cortesia).
      returnedPix:
        last?.pixReturnedAt &&
        last.status === 'canceled' &&
        (last.kind === 'extension' || last.wedding.status === 'draft')
          ? {
              paymentId: last.id,
              kind: last.kind,
              endDate: day(last.periodEnd) ?? '',
              amountCents: last.amountCents,
              returnedAt: last.pixReturnedAt,
            }
          : null,
      // Do mais novo ao mais antigo, pela data do pagamento ou, na tentativa que
      // não foi paga, pela da criação; no empate, pelo id (como na lista do Admin).
      payments: applied
        .sort(
          (a, b) =>
            (b.paidAt ?? b.createdAt).getTime() - (a.paidAt ?? a.createdAt).getTime() ||
            b.id.localeCompare(a.id),
        )
        .map((payment) => ({
          ...payment,
          refundableUntil: refundable.get(payment.id) ?? null,
          disputeDeadline: payment.status === 'disputed' ? day(payment.disputeDeadline) : null,
          periodStart: day(payment.periodStart) ?? '',
          periodEnd: day(payment.periodEnd) ?? '',
          previousEndDate: day(payment.previousEndDate),
        })),
      lastPayer: last
        ? { name: last.payerName, taxIdLast4: last.payerTaxIdLast4, taxIdHash: last.payerTaxIdHash }
        : null,
    };
  }
}
