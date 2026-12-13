import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';

/** A parte da comissão de uma parcela do pagamento (decisão 524(1)). */
export interface CommissionPart {
  installmentNumber: number;
  amountCents: number;
  baseAmountCents: number;
  status: 'pending' | 'available' | 'paid' | 'reversed' | 'blocked' | 'held';
  /** A previsão de liberar, até a parcela entrar; depois, o dia em que libera. */
  availableAt: Date;
  /** Quando a parcela entrou na conta do Kore. */
  receivedAt: Date | null;
  payoutId: string | null;
}

/** As partes de um pagamento somadas, para a tela mostrar uma linha só (decisão 524). */
export interface CommissionPartsSummary {
  /** "de 12": em quantas partes a comissão foi dividida; 1 no Pix e à vista. */
  total: number;
  /** "3 de 12": as partes cuja parcela já entrou na conta do Kore. */
  received: number;
  pendingCents: number;
  /** Disponível fora de repasse. */
  availableCents: number;
  inPayoutCents: number;
  paidCents: number;
  /** A próxima parte a liberar; nula sem nenhuma, ou só com as atrasadas. */
  nextReleaseAt: Date | null;
  /** Há parcela que passou da previsão sem entrar: a tela diz que atrasou, sem data (524(6)). */
  late: boolean;
}

type Releasing = Pick<CommissionPart, 'status' | 'availableAt' | 'receivedAt'>;

/**
 * A parte que aguarda e passou do dia previsto sem a parcela entrar (decisão 524(6)). O dia de
 * `now` é calculado uma vez, para uma lista inteira de partes.
 */
export function latePartCheck({ now }: { now: Date }): (part: Releasing) => boolean {
  const dayOf = (at: Date) => localDate({ at, timezone: DEFAULT_TIMEZONE });
  const today = dayOf(now);
  return (part) =>
    part.status === 'pending' && part.receivedAt === null && dayOf(part.availableAt) < today;
}

/** A menor data das que aguardam; a atrasada não tem data (decisão 524(6)). */
export function nextPartRelease({
  parts,
  isLate,
}: {
  parts: readonly Releasing[];
  isLate: (part: Releasing) => boolean;
}): Date | null {
  return parts
    .filter((part) => part.status === 'pending' && !isLate(part))
    .reduce<Date | null>(
      (next, { availableAt }) => (next === null || availableAt < next ? availableAt : next),
      null,
    );
}

/**
 * O estado do pagamento é o da parte que mais pede atenção: o que trava (retida, bloqueada) e o
 * que caiu (estornada) antes do que anda. Uma parte ainda a liberar deixa o todo aguardando.
 */
const STATUS_ORDER: readonly CommissionPart['status'][] = [
  'held',
  'blocked',
  'reversed',
  'pending',
  'available',
  'paid',
];

/**
 * Uma linha por pagamento: os valores somados, e o estado, as datas, o repasse e o motivo da
 * parte que o representa. O id é o da primeira parte, que não muda. A ordem dos pagamentos é a
 * de chegada. Com uma parte só, a linha é a própria comissão.
 */
export function groupCommissionParts<T extends CommissionPart & { id: string; paymentId: string }>({
  rows,
  now,
}: {
  rows: readonly T[];
  now: Date;
}): (T & { parts: CommissionPartsSummary })[] {
  const isLate = latePartCheck({ now });
  const byPayment = new Map<string, T[]>();
  for (const row of rows) {
    const parts = byPayment.get(row.paymentId);
    if (parts) parts.push(row);
    else byPayment.set(row.paymentId, [row]);
  }
  return [...byPayment.values()].map((unsorted) => {
    const parts = [...unsorted].sort((a, b) => a.installmentNumber - b.installmentNumber);
    const status = STATUS_ORDER.find((value) => parts.some((part) => part.status === value));
    const main = parts.find((part) => part.status === status) ?? parts[0];
    const sum = (filter: (part: T) => boolean) =>
      parts.filter(filter).reduce((total, part) => total + part.amountCents, 0);
    return {
      ...main,
      id: parts[0].id,
      amountCents: sum(() => true),
      baseAmountCents: parts.reduce((total, part) => total + part.baseAmountCents, 0),
      parts: {
        total: parts.length,
        received: parts.filter(({ receivedAt }) => receivedAt !== null).length,
        pendingCents: sum((part) => part.status === 'pending'),
        availableCents: sum((part) => part.status === 'available' && part.payoutId === null),
        inPayoutCents: sum((part) => part.status === 'available' && part.payoutId !== null),
        paidCents: sum((part) => part.status === 'paid'),
        nextReleaseAt: nextPartRelease({ parts, isLate }),
        late: parts.some(isLate),
      },
    };
  });
}

/** Uma parte nova, com a parcela do pagamento a que ela está presa. */
export interface NewCommissionPart {
  installmentNumber: number;
  installmentCount: number;
  /** A parcela do cartão que a libera: com menos partes que parcelas, as últimas (524(2)). */
  paymentInstallment: number;
  amountCents: number;
  baseAmountCents: number;
}

/**
 * Divide a comissão pelas parcelas do pagamento (decisão 524(1) e (2)): partes iguais em
 * centavos, com a sobra na última, e nunca uma parte zero. As duas somas fecham.
 */
export function splitCommission({
  amountCents,
  baseAmountCents,
  installments,
}: {
  amountCents: number;
  baseAmountCents: number;
  installments: number;
}): NewCommissionPart[] {
  const count = Math.max(1, Math.min(installments, amountCents, baseAmountCents));
  const share = (total: number, number: number) => {
    const each = Math.floor(total / count);
    return number < count ? each : total - each * (count - 1);
  };
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return {
      installmentNumber: number,
      installmentCount: count,
      paymentInstallment: installments - count + number,
      amountCents: share(amountCents, number),
      baseAmountCents: share(baseAmountCents, number),
    };
  });
}

/** Quando a parte libera: com a parcela na conta e o prazo mínimo cumprido, o que vier depois. */
export function partAvailableAt({
  holdUntil,
  installment,
}: {
  holdUntil: Date;
  installment: { expectedAt: Date; receivedAt: Date | null };
}): Date {
  const entry = installment.receivedAt ?? installment.expectedAt;
  return entry > holdUntil ? entry : holdUntil;
}
