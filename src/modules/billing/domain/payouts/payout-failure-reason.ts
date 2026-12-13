/**
 * Por que o Pix de saída ficou sem resultado, do menor ao maior risco de ele já
 * ter saído (decisão 516(4)): sem a chave, nada foi enviado; o não encontrado
 * não prova que não saiu; o envio sem resposta pode ter saído.
 */
const BY_RISK = ['pix_key_unavailable', 'transfer_not_found', 'gateway_unavailable'] as const;
export type PayoutStuckReason = (typeof BY_RISK)[number];

/** O Pix aceito e ainda sem desfecho depois disto abre o alerta de novo (517(3)). */
const ACCEPTED_STALE_AFTER_MS = 24 * 60 * 60_000;

export function acceptedTooLongAgo({
  acceptedAt,
  now,
}: {
  acceptedAt: Date | null;
  now: Date;
}): boolean {
  return acceptedAt !== null && now.getTime() - acceptedAt.getTime() > ACCEPTED_STALE_AFTER_MS;
}

/**
 * O motivo que fica no repasse e no alerta: o de maior risco, até o repasse se
 * resolver. Depois de um envio sem resposta, uma tentativa que nem chegou a
 * enviar não pode dizer que o Pix não foi enviado. Nem depois de o gateway ter
 * aceitado o Pix (517(2)).
 */
export function prevailingStuckReason({
  current,
  next: attempt,
  accepted,
}: {
  /** O motivo gravado neste processamento; nulo no primeiro. */
  current: string | null;
  next: PayoutStuckReason;
  /** O gateway já aceitou o Pix neste processamento. */
  accepted: boolean;
}): PayoutStuckReason {
  const next = accepted && attempt === 'pix_key_unavailable' ? 'transfer_not_found' : attempt;
  const recorded = BY_RISK.find((reason) => reason === current);
  return recorded && BY_RISK.indexOf(recorded) > BY_RISK.indexOf(next) ? recorded : next;
}
