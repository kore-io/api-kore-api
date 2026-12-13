import {
  groupCommissionParts,
  latePartCheck,
  nextPartRelease,
  type CommissionPartsSummary,
} from '@/modules/billing/domain/payouts/commission-parts';

export type ReferralSource =
  | 'created_by_planner'
  | 'created_by_seller'
  | 'referral_link'
  | 'invited_before_payment'
  | 'admin_reassigned';

/** A parte de uma comissão como a indicadora a lê (Comissões do indicador RN07 e RN10). */
export interface CommissionRow {
  id: string;
  paymentId: string;
  /** A parcela desta parte (decisão 524(1)); a entrada dela em `receivedAt`. */
  installmentNumber: number;
  receivedAt: Date | null;
  weddingId: string;
  weddingPurged: boolean;
  partnerNames: [string, string] | null;
  clickable: boolean;
  paymentKind: 'publication' | 'extension';
  /** Como o casamento ficou atribuído (a coluna Origem de Por casamento; decisão 346(1)). */
  referralSource: ReferralSource | null;
  baseAmountCents: number;
  amountCents: number;
  ratePercent: number;
  status: 'pending' | 'available' | 'paid' | 'reversed' | 'blocked' | 'held';
  availableAt: Date;
  paidAt: Date | null;
  createdAt: Date;
  payoutId: string | null;
  /** O motivo do bloqueio (o contrato devolve; a tela mostra só a legenda, RN07). */
  blockReason: 'self_referral' | 'referrer_blocked' | 'admin' | 'wedding_blocked' | null;
  /**
   * O motivo da retenção (status `held`; decisões 444(4) e 447(1)): o reembolso (pedido ou
   * já feito) ou a contestação do pagamento (aberta ou perdida). Nulo fora da retenção e na
   * retenção sem motivo conhecido.
   */
  holdReason: 'refund' | 'dispute' | null;
}

export interface CommissionBalances {
  /** Disponível: available fora de repasse (RN02; mais os ajustes, no PR do repasse). */
  availableCents: number;
  /** Aguardando liberação. */
  pendingCents: number;
  /** Já recebido. */
  receivedCents: number;
  /** "(R$ 158,04 em repasse)": available dentro de um repasse ainda não pago. */
  inPayoutCents: number;
}

/** Um ajuste da comissão (o negativo do estorno da já paga, ou o manual do Admin). */
export interface AdjustmentRow {
  id: string;
  /** refund · chargeback · manual (o do Admin). */
  reason: string;
  createdAt: Date;
  amountCents: number;
  /** A comissão ajustada; nulo no ajuste manual do Admin. */
  commissionId: string | null;
  payoutId: string | null;
  /** O estado do repasse em que o ajuste entrou; nulo sem repasse. */
  payoutStatus: 'requested' | 'held' | 'processing' | 'paid' | 'rejected' | null;
}

/**
 * Os saldos (RN02 e RN07): `blocked`, `held` e `reversed` ficam fora. O
 * Disponível soma os ajustes sem repasse (invariante 7; B6-2); o ajuste num
 * repasse pago soma no Já recebido, e o de um repasse ainda não pago, no "em
 * repasse" (a mesma regra do Backoffice, RN08).
 */
export function commissionBalances(
  rows: readonly CommissionRow[],
  adjustments: readonly AdjustmentRow[] = [],
): CommissionBalances {
  const sum = (filter: (row: CommissionRow) => boolean) =>
    rows.filter(filter).reduce((total, row) => total + row.amountCents, 0);
  const adjusted = (place: 'none' | 'open' | 'paid') =>
    adjustments
      .filter((adjustment) =>
        adjustment.payoutId === null
          ? place === 'none'
          : adjustment.payoutStatus === 'paid'
            ? place === 'paid'
            : place === 'open',
      )
      .reduce((total, adjustment) => total + adjustment.amountCents, 0);
  return {
    availableCents:
      sum((row) => row.status === 'available' && row.payoutId === null) + adjusted('none'),
    pendingCents: sum((row) => row.status === 'pending'),
    receivedCents: sum((row) => row.status === 'paid') + adjusted('paid'),
    inPayoutCents:
      sum((row) => row.status === 'available' && row.payoutId !== null) + adjusted('open'),
  };
}

/**
 * A próxima liberação (decisão 349, acréscimo): a menor `availableAt` das
 * comissões pending; nula sem nenhuma. A parte atrasada não tem data (524(6)).
 */
export function nextReleaseAt({
  rows,
  now,
}: {
  rows: readonly CommissionRow[];
  now: Date;
}): Date | null {
  return nextPartRelease({ parts: rows, isLate: latePartCheck({ now }) });
}

/** Alguma parcela passou da previsão sem entrar (decisão 524(6)). */
export function hasLatePart({ rows, now }: { rows: readonly CommissionRow[]; now: Date }): boolean {
  return rows.some(latePartCheck({ now }));
}

export interface WeddingCommissions {
  weddingId: string;
  weddingPurged: boolean;
  partnerNames: [string, string] | null;
  clickable: boolean;
  /** A Origem (decisão 346(1)). */
  referralSource: ReferralSource | null;
  /** Pagamentos: quantos pagamentos geraram as comissões que entram na soma. */
  paymentsCount: number;
  pendingCents: number;
  /** Disponível: a available fora de repasse e os ajustes do casal sem repasse (decisão 350(12)). */
  availableCents: number;
  /** Já recebido: as comissões pagas e os ajustes do casal num repasse pago (RN02; decisão 350(12)). */
  receivedCents: number;
  /**
   * Total: aguardando, disponível (também a que está em repasse) e paga, como no
   * Link de indicação (RN08), e todos os ajustes do casal (decisão 350(12)).
   */
  totalCents: number;
  /** As datas de liberação das que aguardam ("Libera em 09/09" · "libera em 02/10 e em 10/10"). */
  releaseDates: Date[];
  /** Há parcela atrasada deste casal: fora das datas (decisão 524(6)). */
  late: boolean;
}

/** Os estados que entram nas somas por casal (RN08): Estornada, Bloqueada e Retida ficam fora. */
const COUNTED: readonly CommissionRow['status'][] = ['pending', 'available', 'paid'];

/**
 * A aba Por casamento (RN07; decisão 346(1)): a soma por casal; Estornada,
 * Bloqueada e Retida não entram (RN08, a mesma regra da coluna do Link de
 * indicação). O casal só com elas fica na lista, com zero. Os ajustes do
 * casamento entram como no topo (RN02), recortados pelo casal (decisão
 * 350(12)): o sem repasse no Disponível, o de um repasse pago no Já recebido,
 * o de um repasse ainda não pago em nenhum dos dois; todos no Total. O ajuste
 * manual, sem comissão, fica só no topo.
 */
export function commissionsByWedding({
  rows,
  adjustments = [],
  now,
}: {
  rows: readonly CommissionRow[];
  adjustments?: readonly AdjustmentRow[];
  now: Date;
}): WeddingCommissions[] {
  const byWedding = new Map<string, WeddingCommissions>();
  const counted = new Set<string>();
  const isLate = latePartCheck({ now });
  for (const row of rows) {
    const entry =
      byWedding.get(row.weddingId) ??
      byWedding
        .set(row.weddingId, {
          weddingId: row.weddingId,
          weddingPurged: row.weddingPurged,
          partnerNames: row.partnerNames,
          clickable: row.clickable,
          referralSource: row.referralSource,
          paymentsCount: 0,
          availableCents: 0,
          pendingCents: 0,
          receivedCents: 0,
          totalCents: 0,
          releaseDates: [],
          late: false,
        })
        .get(row.weddingId)!;
    if (!COUNTED.includes(row.status)) continue;
    // Pagamentos, e não partes (decisão 524).
    if (!counted.has(row.paymentId)) entry.paymentsCount += 1;
    counted.add(row.paymentId);
    entry.totalCents += row.amountCents;
    if (row.status === 'paid') entry.receivedCents += row.amountCents;
    if (row.status === 'available' && row.payoutId === null)
      entry.availableCents += row.amountCents;
    if (row.status === 'pending') {
      entry.pendingCents += row.amountCents;
      if (isLate(row)) entry.late = true;
      else entry.releaseDates.push(row.availableAt);
    }
  }
  const weddingOf = new Map(rows.map((row) => [row.id, row.weddingId]));
  for (const adjustment of adjustments) {
    const weddingId = adjustment.commissionId ? weddingOf.get(adjustment.commissionId) : undefined;
    const entry = weddingId ? byWedding.get(weddingId) : undefined;
    if (!entry) continue;
    entry.totalCents += adjustment.amountCents;
    if (adjustment.payoutId === null) entry.availableCents += adjustment.amountCents;
    else if (adjustment.payoutStatus === 'paid') entry.receivedCents += adjustment.amountCents;
  }
  for (const entry of byWedding.values())
    entry.releaseDates.sort((left, right) => left.getTime() - right.getTime());
  return [...byWedding.values()];
}

/**
 * A soma dos ajustes que já estão no Disponível, os sem repasse ("já com o
 * ajuste de −R$ 50,02"; decisão 346(2)); o de um repasse sai daqui junto com ele.
 */
export function availableAdjustmentsCents(adjustments: readonly AdjustmentRow[]): number {
  return adjustments
    .filter((adjustment) => adjustment.payoutId === null)
    .reduce((total, adjustment) => total + adjustment.amountCents, 0);
}

/** "Ana & Marcos": os primeiros nomes do casal; nulo no casamento apagado (RN07; B5-8). */
export function commissionCoupleNames(partnerNames: [string, string] | null): string | null {
  if (!partnerNames) return null;
  const names = partnerNames.map((name) => name.trim()).filter(Boolean);
  return names.length > 0 ? names.join(' & ') : null;
}

/** A comissão de um pagamento, com as partes somadas (decisão 524). */
export type PaymentCommission = CommissionRow & { parts: CommissionPartsSummary };

/** Uma linha da aba Por pagamento: a comissão ou o ajuste (em vermelho, sem selo; RN07). */
export type CommissionPaymentLine =
  | { kind: 'commission'; at: Date; commission: PaymentCommission }
  | {
      kind: 'adjustment';
      at: Date;
      adjustment: AdjustmentRow;
      /** A comissão ajustada (o casamento da linha); nula no ajuste manual (decisão 347(2)). */
      commission: CommissionRow | null;
    };

/**
 * A aba Por pagamento: as comissões e os ajustes juntos, o mais novo primeiro;
 * o ajuste leva a comissão que ajustou, para a linha mostrar o casamento (347(2)).
 * As partes de um pagamento são uma linha, e os ajustes do estorno delas também, um por
 * repasse em que entraram (decisão 524).
 */
export function commissionPaymentLines({
  rows,
  adjustments,
  now,
}: {
  rows: readonly CommissionRow[];
  adjustments: readonly AdjustmentRow[];
  now: Date;
}): CommissionPaymentLine[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return [
    ...groupCommissionParts({ rows, now }).map((commission) => ({
      kind: 'commission' as const,
      at: commission.createdAt,
      commission,
    })),
    ...joinPartAdjustments({ adjustments, byId }).map((adjustment) => ({
      kind: 'adjustment' as const,
      at: adjustment.createdAt,
      adjustment,
      commission: adjustment.commissionId ? (byId.get(adjustment.commissionId) ?? null) : null,
    })),
  ].sort((left, right) => right.at.getTime() - left.at.getTime());
}

/** O estorno de um pagamento com partes já pagas gera um ajuste por parte: aqui, um só. */
function joinPartAdjustments({
  adjustments,
  byId,
}: {
  adjustments: readonly AdjustmentRow[];
  byId: ReadonlyMap<string, CommissionRow>;
}): AdjustmentRow[] {
  const joined = new Map<string, AdjustmentRow>();
  for (const adjustment of adjustments) {
    const paymentId = adjustment.commissionId && byId.get(adjustment.commissionId)?.paymentId;
    const key = paymentId
      ? [paymentId, adjustment.reason, adjustment.payoutId].join(':')
      : adjustment.id;
    const line = joined.get(key);
    if (line) line.amountCents += adjustment.amountCents;
    else joined.set(key, { ...adjustment });
  }
  return [...joined.values()];
}

export interface ReferredCommission {
  totalCents: number;
  /** A soma de cada estado, na ordem Disponível · Aguardando · Paga; sem os vazios. */
  byStatus: { status: 'available' | 'pending' | 'paid'; amountCents: number }[];
}

/**
 * A coluna Comissão do Link de indicação (RN08; Contrato de API): a soma das
 * comissões do casal com os estados; Estornada, Bloqueada e Retida não entram.
 * A disponível que está num repasse aberto continua disponível (o status dela).
 */
export function referredCommission(rows: readonly CommissionRow[]): ReferredCommission {
  const byStatus = (['available', 'pending', 'paid'] as const)
    .map((status) => ({
      status,
      amountCents: rows
        .filter((row) => row.status === status)
        .reduce((total, row) => total + row.amountCents, 0),
    }))
    .filter((entry) => rows.some((row) => row.status === entry.status));
  return {
    totalCents: byStatus.reduce((total, entry) => total + entry.amountCents, 0),
    byStatus,
  };
}
