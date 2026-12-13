/** Um pagamento que a reconciliação confere (Publicar e pagar RN11). */
export interface ReconcilingPayment {
  id: string;
  weddingId: string;
  kind: 'publication' | 'extension';
  method: 'pix' | 'card';
  status: 'pending' | 'paid' | 'failed' | 'canceled' | 'refund_requested' | 'refunded' | 'disputed';
  shortCode: number;
  amountCents: number;
  /** O que o Kore gravou como cobrado na confirmação; nulo antes dela. */
  gatewayChargedCents: number | null;
  /** Nulo no Pix cujo código não veio na criação (RN03, passo 3). */
  pixCopyPaste: string | null;
  dueAt: Date | null;
  createdAt: Date;
  refundRequestedAt: Date | null;
  refundFailedAt: Date | null;
}

/**
 * As leituras da reconciliação (RN11), pela conexão do backoffice (worker),
 * fora da RLS por casamento. `weddingId` recorta a rodada a um casamento só
 * (o teste e a rota dev; a rotina roda sem ele).
 */
export interface PaymentReconciliationReader {
  /** Os pendentes criados antes do corte, inclusive os sem id do gateway (B2-1). */
  stalePending(input: {
    createdBefore: Date;
    weddingId?: string;
    limit: number;
  }): Promise<ReconcilingPayment[]>;
  /**
   * Os `refund_requested` e `disputed`, sem corte, e os `paid` (decisão 515):
   * até 180 dias do pagamento ou, no parcelado, da última parcela; os mais
   * antigos só no seu dia do mês, de 1 a 28, tirado do id. Em páginas pelo id,
   * depois de `afterId` e até `untilId`, inclusive.
   */
  settled(input: {
    now: Date;
    monthDays: number[];
    afterId: string | null;
    untilId?: string | null;
    weddingId?: string;
    limit: number;
  }): Promise<ReconcilingPayment[]>;
  /**
   * Os estornos pedidos que nunca tentaram (Pagamentos e arrependimento RN04):
   * o job não entrou na fila depois do commit (Redis fora).
   */
  refundsNeverAttempted(input: {
    requestedBefore: Date;
    weddingId?: string;
    limit: number;
  }): Promise<{ id: string }[]>;
  /** Os pagamentos dessas referências (a referência é o id do Payment). */
  byReferences({ references }: { references: string[] }): Promise<ReconcilingPayment[]>;
}

export const PAYMENT_RECONCILIATION_READER = Symbol('PaymentReconciliationReader');
