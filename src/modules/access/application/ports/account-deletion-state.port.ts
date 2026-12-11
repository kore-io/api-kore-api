/**
 * Se a pessoa está nos 7 dias da exclusão da conta (Conta RN09): a leitura do
 * guard, que roda antes da transação da requisição.
 */
export interface AccountDeletionState {
  /** O dia do fim do acesso (AAAA-MM-DD) do pedido aberto; nulo sem pedido. */
  openEndsOn({ userId }: { userId: string }): Promise<string | null>;
}

export const ACCOUNT_DELETION_STATE = Symbol('AccountDeletionState');
