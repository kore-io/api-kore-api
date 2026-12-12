import type { AccountDeletionHoldKind } from '@/modules/billing/application/ports/account-deletion-preview.reader.port';

/**
 * A trava que o pedido mostra quando há mais de uma (Retenção RN06): a mesma ordem da
 * função do banco (`account_deletion_wedding_holds`), com o repasse em processamento
 * por último: passa sozinho. A fila
 * do Admin lista todas; o pedido guarda esta (`hold_kind`).
 */
export const HOLD_PRIORITY: readonly AccountDeletionHoldKind[] = [
  'dispute',
  'refund_in_progress',
  'wedding_blocked',
  'refund_window',
  'payout_processing',
];

interface Hold {
  kind: AccountDeletionHoldKind;
  until: Date | null;
}

/** Uma trava por tipo, na ordem de `HOLD_PRIORITY`. */
export function holdsByKind(holds: readonly Hold[]): Hold[] {
  return HOLD_PRIORITY.flatMap((kind) => {
    const same = holds.filter((hold) => hold.kind === kind);
    if (same.length === 0) return [];
    // Com datas, a mais distante: a lápide só sai quando a última passar.
    const dated = same.flatMap((hold) => (hold.until ? [hold.until] : []));
    const until = dated.length === same.length ? new Date(Math.max(...dated.map(Number))) : null;
    return [{ kind, until }];
  });
}

export function strongestHold(holds: readonly Hold[]): Hold | null {
  return holdsByKind(holds)[0] ?? null;
}
