/** As datas e o status do casamento (Publicar e pagar, GET …/billing): todos os vínculos leem. */
export interface BillingLifecycle {
  status: string;
  publishedAt: Date | null;
  endDate: string | null;
  paidThrough: string | null;
  graceUntil: string | null;
  expiredAt: string | null;
  purgeAt: string | null;
  publicationSource: 'courtesy' | 'payment' | null;
  /** O booleano da função (RN06; G3): sem valores. */
  awaitingPayment: boolean;
}

export interface BillingPendingPayment {
  paymentId: string;
  kind: 'publication' | 'extension';
  method: 'pix' | 'card';
  /** A data de saída do ar pedida (o `endDate` do POST), AAAA-MM-DD (decisão 324(3)). */
  endDate: string;
  amountCents: number;
  dueAt: Date | null;
  /** Nulo no Pix enquanto o código não chegou do gateway (decisão 516(2)). */
  pixCopyPaste: string | null;
  /** O Pix foi pago e o banco o analisa (decisão 511(3)). */
  underReview: boolean;
}

/** O Pix que o banco devolveu antes de confirmar (decisões 513 e 516(2)). */
export interface BillingReturnedPix {
  paymentId: string;
  kind: 'publication' | 'extension';
  /** A data de saída do ar pedida, AAAA-MM-DD, para gerar o novo. */
  endDate: string;
  amountCents: number;
  returnedAt: Date;
}

export interface BillingPaymentRow {
  id: string;
  kind: 'publication' | 'extension';
  periodStart: string;
  periodEnd: string;
  monthsCovered: number;
  amountCents: number;
  method: 'pix' | 'card';
  installments: number;
  status: string;
  /** Quando a tentativa foi criada: a data da linha que não foi paga (Pendente, Não aprovado). */
  createdAt: Date;
  paidAt: Date | null;
  /**
   * O último instante para desistir (Pagamentos e arrependimento RN02), no fuso
   * do casamento; só no pago e dentro do prazo.
   */
  refundableUntil: Date | null;
  /** O prazo da defesa na contestação (RN06), AAAA-MM-DD; só no `disputed`. */
  disputeDeadline: string | null;
  /** A `endDate` gravada na confirmação da extensão (RN03), AAAA-MM-DD; nula na publicação. */
  previousEndDate: string | null;
}

/** Só o dono (RLS de payments): o pendente, os pagamentos aplicados e o último pagador. */
export interface BillingMoneyView {
  pendingPayment: BillingPendingPayment | null;
  /** Só enquanto é a última tentativa do casamento. */
  returnedPix: BillingReturnedPix | null;
  payments: BillingPaymentRow[];
  /** O hash fica no servidor: serve só para achar o cliente do gateway (decisão 316(3)). */
  lastPayer: { name: string; taxIdLast4: string; taxIdHash: string } | null;
}

export interface BillingViewReader {
  lifecycle({ weddingId }: { weddingId: string }): Promise<BillingLifecycle | null>;
  money({ weddingId, now }: { weddingId: string; now: Date }): Promise<BillingMoneyView>;
}

export const BILLING_VIEW_READER = Symbol('BillingViewReader');
