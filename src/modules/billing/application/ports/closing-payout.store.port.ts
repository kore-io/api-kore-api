/**
 * O que a rotina do encerramento fez com um indicador que saiu (Conta RN15):
 * `created` com o repasse; `written_off` o saldo negativo baixado; `checking`/`no_pix_key`
 * esperam o Admin; `waiting_commissions`,
 * `waiting_installments`, `created_open`, `empty`, `paid` e `not_closing`
 * não pedem nada.
 */
export type ClosingOutcome =
  | { result: 'created'; payoutId: string; amountCents: number }
  | { result: 'written_off'; amountCents: number }
  | {
      result: 'checking';
      reason: 'open_payout' | 'recent_pix_key' | 'rejected_payout';
      amountCents: number;
    }
  | { result: 'no_pix_key'; amountCents: number }
  | {
      result:
        | 'waiting_commissions'
        | 'waiting_installments'
        | 'created_open'
        | 'empty'
        | 'paid'
        | 'not_closing';
    };

/** A conexão do backoffice, na transação corrente (kore_backoffice): a função trava o Referrer. */
export interface ClosingPayoutStore {
  /** Os indicadores inativos com o que ainda resolver: comissão, saldo, ajuste ou repasse. */
  candidateIds(): Promise<string[]>;
  close(input: {
    referrerId: string;
    payoutId: string;
    idempotencyKey: string;
    externalRef: string;
    now: Date;
  }): Promise<ClosingOutcome>;
  log(input: {
    action: string;
    entityType: string;
    entityId: string;
    data: Record<string, unknown>;
    now: Date;
  }): Promise<void>;
}

export const CLOSING_PAYOUT_STORE = Symbol('ClosingPayoutStore');
