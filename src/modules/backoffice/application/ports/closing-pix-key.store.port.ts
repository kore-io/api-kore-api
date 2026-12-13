/** O estado do encerramento de um indicador que saiu (Conta RN15), lido do banco. */
export type ClosingStateName =
  | 'not_closing'
  | 'waiting_commissions'
  | 'waiting_installments'
  | 'created'
  | 'negative'
  | 'empty'
  | 'paid'
  | 'checking'
  | 'no_pix_key'
  | 'ready';

export interface ClosingState {
  state: ClosingStateName;
  reason: 'open_payout' | 'recent_pix_key' | 'rejected_payout' | null;
  balanceCents: number;
  since: Date | null;
}

export interface ClosingReferrer {
  id: string;
  taxIdType: 'cpf' | 'cnpj' | null;
  taxIdHash: string | null;
  /** Há repasse `requested`, `held` ou `processing` (a chave não troca por baixo dele). */
  openPayout: boolean;
}

/** As escritas do Admin na chave do saldo guardado, na transação do kore_backoffice. */
export interface ClosingPixKeyStore {
  /** Trava o Referrer; nulo se não existe. */
  lock(input: { referrerId: string }): Promise<ClosingReferrer | null>;
  state(input: { referrerId: string; now: Date }): Promise<ClosingState>;
  /** A chave nova vale já, e a que valia fica substituída; o log `referrer.closing_pix_key_set`. */
  setKey(input: {
    referrerId: string;
    keyType: string;
    encrypted: string;
    hash: string;
    masked: string;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<void>;
  /** As conferências erradas ficam no log, sem o documento. */
  logChecksFailed(input: { referrerId: string; adminUserId: string; now: Date }): Promise<void>;
}

export const CLOSING_PIX_KEY_STORE = Symbol('ClosingPixKeyStore');
