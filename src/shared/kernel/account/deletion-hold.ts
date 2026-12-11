/** O que segura a lápide da conta que pediu a exclusão (Conta RN11; contrato C10). */
export interface DeletionHold {
  kind:
    'dispute' | 'refund_in_progress' | 'wedding_blocked' | 'refund_window' | 'payout_processing';
  until: string | null;
}
