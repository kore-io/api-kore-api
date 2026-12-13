/** A parte que a rodada liberou, com o pagamento dela. */
interface ReleasedPart {
  id: string;
  paymentId: string;
  installmentNumber: number;
}

/**
 * As partes que viram aviso (decisão 524(5)): só a primeira que libera de cada pagamento. Sai a
 * de menor número da rodada, e nenhuma do pagamento que já tinha parte liberada antes dela.
 */
export function firstReleasedParts<T extends ReleasedPart>({
  released,
  alreadyReleasedPaymentIds,
}: {
  released: readonly T[];
  alreadyReleasedPaymentIds: ReadonlySet<string>;
}): T[] {
  const first = new Map<string, T>();
  for (const part of released) {
    if (alreadyReleasedPaymentIds.has(part.paymentId)) continue;
    const current = first.get(part.paymentId);
    if (!current || part.installmentNumber < current.installmentNumber)
      first.set(part.paymentId, part);
  }
  return [...first.values()];
}

/** O saldo estava abaixo do mínimo do repasse e a rodada o levou até ele (decisão 524(5)). */
export function crossedPayoutMinimum({
  balanceCents,
  releasedCents,
  minimumCents,
}: {
  /** O saldo disponível depois da rodada. */
  balanceCents: number;
  releasedCents: number;
  minimumCents: number;
}): boolean {
  return balanceCents >= minimumCents && balanceCents - releasedCents < minimumCents;
}
