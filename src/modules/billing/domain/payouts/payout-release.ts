/**
 * O Liberar do repasse retido e o Tentar o Pix de novo (Backoffice - cobrança
 * RN09; decisões 355(1) e 424(3) e (4)): a mesma regra para a rota, que recusa,
 * e para a fila, que diz antes o porquê.
 */

/** O que entra no valor do pedido: as comissões que não saíram, mais os ajustes. */
const RELEASABLE: readonly string[] = ['pending', 'available'];

export const isReleasableCommission = (status: string): boolean => RELEASABLE.includes(status);

/** O valor do Liberar: sem as comissões que saíram ou seguem retidas, com os ajustes. */
export function releaseAmountCents({
  commissions,
  adjustmentsCents,
}: {
  commissions: { status: string; amountCents: number }[];
  adjustmentsCents: number;
}): number {
  return (
    commissions
      .filter((commission) => isReleasableCommission(commission.status))
      .reduce((sum, commission) => sum + commission.amountCents, 0) + adjustmentsCents
  );
}

export type ReleaseRefusal =
  | { result: 'referrer_blocked' }
  | { result: 'pix_key_change_pending' }
  | { result: 'still_held' }
  | { result: 'below_minimum'; amountCents: number; minimumCents: number };

/**
 * Por que o retido não pode ser liberado, nesta ordem: o cadastro bloqueado, a
 * troca de chave que ainda não vale, a comissão em estorno ou em contestação (o
 * desfecho decide) e o valor abaixo do repasse mínimo. Nulo: libera.
 */
export function releaseRefusal({
  referrerStatus,
  closing = false,
  pendingPixKey,
  commissions,
  adjustmentsCents,
  minimumCents,
}: {
  referrerStatus: string;
  /** O repasse de encerramento (Conta RN15): o indicador está inativo, e não há mínimo. */
  closing?: boolean;
  pendingPixKey: boolean;
  commissions: { status: string; amountCents: number }[];
  adjustmentsCents: number;
  minimumCents: number;
}): ReleaseRefusal | null {
  if (referrerStatus !== 'active' && !(closing && referrerStatus === 'inactive'))
    return { result: 'referrer_blocked' };
  if (pendingPixKey) return { result: 'pix_key_change_pending' };
  if (commissions.some((commission) => commission.status === 'held'))
    return { result: 'still_held' };
  const amountCents = releaseAmountCents({ commissions, adjustmentsCents });
  // O encerramento paga o saldo inteiro, sem o repasse mínimo, desde que sobre algum.
  const minimum = closing ? 1 : minimumCents;
  if (amountCents < minimum) return { result: 'below_minimum', amountCents, minimumCents: minimum };
  return null;
}

/** O motivo do botão desabilitado, como a fila o diz (decisão 424(4)). */
export const RELEASE_BLOCK_REASONS = [
  'below_minimum',
  'held',
  'referrer_blocked',
  'pix_key_change',
] as const;
export type ReleaseBlockReason = (typeof RELEASE_BLOCK_REASONS)[number];

const BLOCK_REASON: Record<ReleaseRefusal['result'], ReleaseBlockReason> = {
  referrer_blocked: 'referrer_blocked',
  pix_key_change_pending: 'pix_key_change',
  still_held: 'held',
  below_minimum: 'below_minimum',
};

export const releaseBlockReason = (refusal: ReleaseRefusal): ReleaseBlockReason =>
  BLOCK_REASON[refusal.result];

/**
 * O Tentar o Pix de novo só vale no repasse em processamento com a falha aberta:
 * o que não falhou pode pagar duas vezes (decisão 355(1)).
 */
export const canRetryPayout = ({
  status,
  openFailedAlert,
}: {
  status: string;
  openFailedAlert: boolean;
}): boolean => status === 'processing' && openFailedAlert;

/** Por que a comissão está retida, pelo status do pagamento (decisão 424). */
export function heldBy(paymentStatus: string): 'refund' | 'dispute' | null {
  if (paymentStatus === 'disputed') return 'dispute';
  return paymentStatus === 'refund_requested' || paymentStatus === 'refunded' ? 'refund' : null;
}
