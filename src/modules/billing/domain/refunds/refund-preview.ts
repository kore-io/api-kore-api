import { localDate } from '@/shared/kernel/time/local-date';
import { refundEndDate } from './refund-end-date';

/**
 * O que o Reembolsar do Admin faria, antes de fazer (Backoffice - cobrança RN05
 * e RN11; decisão 420(1) a (3)): os mesmos critérios da `apply_payment_refund`
 * e os mesmos do efeito na comissão (Comissões do indicador RN05; 422(5)). É só
 * leitura: quem decide, na hora, é a função do banco. Mudou lá, muda aqui; o
 * e2e compara a prévia com o efeito.
 */
export interface RefundPaymentState {
  id: string;
  code: string;
  kind: 'publication' | 'extension';
  status: string;
  method: 'pix' | 'card';
  monthsCovered: number;
  amountCents: number;
  appliedAt: Date | null;
  paidAt: Date | null;
  /** AAAA-MM-DD, como as demais datas daqui. */
  periodStart: string;
  periodEnd: string;
  previousEndDate: string | null;
  refundRequestedAt: Date | null;
  disputeDeadline: string | null;
}

export interface RefundCommissionState {
  paymentId: string;
  referrerId: string;
  referrerName: string;
  referrerNameAccountDeleted: boolean;
  amountCents: number;
  status: string;
  payoutStatus: string | null;
  /** Já tem o ajuste negativo do reembolso ou da contestação. */
  adjusted: boolean;
}

export interface WeddingRefundState {
  timezone: string | null;
  endDate: string | null;
  /** Todos os pagamentos do casamento. */
  payments: RefundPaymentState[];
  courtesyPeriodStarts: string[];
  commissions: RefundCommissionState[];
  /**
   * O recebido de cada `gateway_amount_mismatch`, aberto ou já resolvido, do
   * mais velho ao mais novo.
   */
  mismatches: { paymentId: string; receivedCents: number; open: boolean }[];
}

export type RefundBlockReason =
  'disputed' | 'already_requested' | 'later_courtesy' | 'not_last_extension';

export interface RefundSituation {
  /** Nulo quando não há o que reembolsar agora. */
  refundPreview: {
    totalCents: number;
    items: {
      code: string;
      kind: 'publication' | 'extension';
      monthsCovered: number;
      method: 'pix' | 'card';
      amountCents: number;
    }[];
    /** Uma linha por indicador; o `paidCents` já saiu e vira ajuste negativo. */
    commissions: {
      referrerName: string;
      referrerNameAccountDeleted: boolean;
      totalCents: number;
      paidCents: number;
    }[];
    /** Para onde a saída do ar volta; só no reembolso de extensão. */
    endDateAfter: string | null;
  } | null;
  /** Por que o Reembolsar está desabilitado; a data é o prazo da defesa ou o dia do pedido. */
  refundBlock: { reason: RefundBlockReason; date: string | null } | null;
  /** O valor menor recebido e não aplicado, com o alerta aberto (RN11). */
  mismatch: { receivedCents: number } | null;
}

const item = (payment: RefundPaymentState, amountCents: number) => ({
  code: payment.code,
  kind: payment.kind,
  monthsCovered: payment.monthsCovered,
  method: payment.method,
  amountCents,
});

/**
 * O que volta a quem pagou é o recebido pelo gateway, porque o estorno é da
 * cobrança inteira (decisão 427): o do alerta de valor diferente, o aberto ou o
 * último; sem alerta, o valor do pagamento.
 */
function receivedCents(payment: RefundPaymentState, wedding: WeddingRefundState): number {
  const alerts = wedding.mismatches.filter((entry) => entry.paymentId === payment.id);
  const alert = alerts.find((entry) => entry.open) ?? alerts.at(-1);
  return alert?.receivedCents ?? payment.amountCents;
}

/** Só a última extensão (RN03), contando as cortesias; a cortesia fala mais alto (420(2)). */
function extensionBlock(
  target: RefundPaymentState,
  wedding: WeddingRefundState,
): RefundBlockReason | null {
  if (wedding.courtesyPeriodStarts.some((start) => start >= target.periodEnd))
    return 'later_courtesy';
  const later = wedding.payments.some(
    (other) =>
      other.id !== target.id &&
      other.kind === 'extension' &&
      other.appliedAt !== null &&
      (other.status === 'paid' || other.status === 'disputed') &&
      other.periodStart > target.periodStart,
  );
  return later ? 'not_last_extension' : null;
}

/** A comissão que o estorno desfaz, por indicador (Comissões do indicador RN05). */
function commissionLines(commissions: RefundCommissionState[]) {
  const lines = new Map<
    string,
    NonNullable<RefundSituation['refundPreview']>['commissions'][number]
  >();
  for (const commission of commissions) {
    const paid = commission.status === 'paid';
    if (commission.status === 'reversed' || (paid && commission.adjusted)) continue;
    const line = lines.get(commission.referrerId) ?? {
      referrerName: commission.referrerName,
      referrerNameAccountDeleted: commission.referrerNameAccountDeleted,
      totalCents: 0,
      paidCents: 0,
    };
    line.totalCents += commission.amountCents;
    // Num repasse em processamento o Pix já foi enviado (422(5)).
    if (paid || commission.payoutStatus === 'processing') line.paidCents += commission.amountCents;
    lines.set(commission.referrerId, line);
  }
  return [...lines.values()].sort((a, b) => a.referrerName.localeCompare(b.referrerName, 'pt-BR'));
}

export function refundSituation({
  paymentId,
  wedding,
}: {
  paymentId: string;
  wedding: WeddingRefundState;
}): RefundSituation {
  const nothing: RefundSituation = { refundPreview: null, refundBlock: null, mismatch: null };
  const target = wedding.payments.find((payment) => payment.id === paymentId);
  if (!target) return nothing;
  const blocked = (reason: RefundBlockReason, date: string | null = null): RefundSituation => ({
    ...nothing,
    refundBlock: { reason, date },
  });

  if (target.status === 'disputed') return blocked('disputed', target.disputeDeadline);
  if (target.status === 'refund_requested')
    return blocked(
      'already_requested',
      target.refundRequestedAt
        ? localDate({ at: target.refundRequestedAt, timezone: wedding.timezone })
        : null,
    );
  if (target.status !== 'paid' || !target.paidAt) return nothing;

  if (!target.appliedAt) {
    const open = wedding.mismatches.some((entry) => entry.paymentId === target.id && entry.open);
    if (!open) return nothing;
    const received = receivedCents(target, wedding);
    // O valor menor: só este pagamento, o recebido, sem mexer no site nem na comissão.
    return {
      refundBlock: null,
      mismatch: { receivedCents: received },
      refundPreview: {
        totalCents: received,
        items: [item(target, received)],
        commissions: [],
        endDateAfter: null,
      },
    };
  }

  if (target.kind === 'extension') {
    const reason = extensionBlock(target, wedding);
    if (reason) return blocked(reason);
  }
  // A publicação leva as extensões pagas e aplicadas; a disputada fica.
  const refunded =
    target.kind === 'extension'
      ? [target]
      : wedding.payments
          .filter(
            (payment) =>
              payment.id === target.id ||
              (payment.kind === 'extension' &&
                payment.status === 'paid' &&
                payment.appliedAt !== null),
          )
          .sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  const ids = new Set(refunded.map((payment) => payment.id));
  const items = refunded.map((payment) => item(payment, receivedCents(payment, wedding)));
  return {
    refundBlock: null,
    mismatch: null,
    refundPreview: {
      totalCents: items.reduce((total, { amountCents }) => total + amountCents, 0),
      items,
      commissions: commissionLines(wedding.commissions.filter((c) => ids.has(c.paymentId))),
      endDateAfter: refundEndDate({
        kind: target.kind,
        refundable: true,
        endDate: wedding.endDate,
        previousEndDate: target.previousEndDate,
      }),
    },
  };
}
