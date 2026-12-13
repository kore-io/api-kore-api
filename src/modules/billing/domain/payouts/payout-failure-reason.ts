/**
 * Por que o Pix de saída ficou sem resultado, do menor ao maior risco de ele já
 * ter saído (decisão 516(4)): sem a chave, nada foi enviado; o não encontrado
 * não prova que não saiu; o envio sem resposta pode ter saído.
 */
const BY_RISK = ['pix_key_unavailable', 'transfer_not_found', 'gateway_unavailable'] as const;
export type PayoutStuckReason = (typeof BY_RISK)[number];

/**
 * O motivo que fica no repasse e no alerta: o de maior risco, até o repasse se
 * resolver. Depois de um envio sem resposta, uma tentativa que nem chegou a
 * enviar não pode dizer que o Pix não foi enviado.
 */
export function prevailingStuckReason({
  current,
  next,
}: {
  /** O motivo gravado neste processamento; nulo no primeiro. */
  current: string | null;
  next: PayoutStuckReason;
}): PayoutStuckReason {
  const recorded = BY_RISK.find((reason) => reason === current);
  return recorded && BY_RISK.indexOf(recorded) > BY_RISK.indexOf(next) ? recorded : next;
}
