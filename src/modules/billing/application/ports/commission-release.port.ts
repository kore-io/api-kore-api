export interface ReleasedCommission {
  id: string;
  referrerUserId: string;
  weddingId: string;
  amountCents: number;
}

/** Uma notificação `commission` gravada na rodada: o push e o e-mail saem por ela. */
export interface CommissionNotice {
  userId: string;
  weddingId: string;
  groupKey: string;
}

/**
 * A liberação das comissões (Comissões do indicador RN02 e RN09), pela conexão
 * do backoffice: numa transação, `pending → available` quando a data do
 * `availableAt` no fuso de São Paulo chega (não a hora; B6-5), e a notificação
 * `commission` à pessoa indicadora. `referrerId` recorta a rodada (o teste).
 * Dois avisos (decisão 524(5)): a primeira parte liberada de cada pagamento, e
 * o saldo disponível que passou do mínimo do repasse nesta rodada. `skipped`: as comissões
 * vencidas cujo casamento ou indicador estava ocupado; a próxima rodada as libera.
 */
export interface CommissionRelease {
  release(input: {
    now: Date;
    referrerId?: string;
    /** Libera o que está livre de um indicador que tem outra comissão ocupada; senão, ele espera inteiro. */
    partial: boolean;
  }): Promise<{
    released: ReleasedCommission[];
    notices: CommissionNotice[];
    skipped: string[];
  }>;
}

export const COMMISSION_RELEASE = Symbol('CommissionRelease');
