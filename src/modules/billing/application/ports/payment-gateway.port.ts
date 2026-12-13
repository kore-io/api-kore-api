import type { PaymentInstallment } from '@/modules/billing/domain/payments/payment-installments';

/**
 * Porta do gateway de pagamento (Publicar e pagar RN14; revisão técnica
 * B2-15). Os tipos são fixos e do Kore: cada adaptador traduz o gateway para
 * eles. Toda chamada acontece fora de transação, depois do commit do estado
 * que a registra (RN19).
 */

/** Resultado de uma cobrança nova (RN14). */
export type ChargeOutcome = 'pending' | 'confirmed' | 'refused';

/**
 * O estado de uma cobrança na consulta (RN09: o webhook é gatilho, a consulta
 * é a fonte). `overdue` é o Pix vencido ainda não cancelado. `under_review` é
 * o Pix pago e retido em análise (decisão 511(3)); `unknown`, o estado que o
 * adaptador não sabe traduzir. Nenhum dos dois paga nem cancela, e o segundo
 * vira alerta na reconciliação (decisão 513).
 */
export type GatewayChargeStatus =
  | 'pending'
  | 'overdue'
  | 'under_review'
  | 'unknown'
  | 'confirmed'
  | 'refused'
  | 'canceled'
  | 'refunded'
  | 'refund_failed'
  | 'disputed'
  | 'dispute_lost';

/** Uma cobrança como o gateway a vê, com o total normalizado (nunca a parcela; B2-7). */
export interface GatewayCharge {
  gatewayPaymentId: string;
  externalReference: string;
  status: GatewayChargeStatus;
  /** O total cobrado, somadas as parcelas. Nulo enquanto não confirmado. */
  chargedCents: number | null;
  feeCents: number | null;
  netCents: number | null;
  cardLast4: string | null;
  /** Por que o cartão foi recusado ou o estorno falhou, sem dado pessoal. */
  failureReason: string | null;
  /** O prazo da defesa na contestação, AAAA-MM-DD (Pagamentos e arrependimento RN06). */
  disputeDeadline: string | null;
  /**
   * As parcelas do cartão confirmado, com a previsão e a entrada na conta do Kore. A entrada é
   * a liquidação da parcela, nunca a antecipação (decisão 524(7)). Vazia no Pix e quando o
   * adaptador não sabe.
   */
  installments: PaymentInstallment[];
}

/** O que o cartão pede depois da cobrança (B2-16): nada, ou o checkout hospedado. */
export type NextAction = { type: 'none' } | { type: 'redirect'; url: string };

export interface ChargeResult {
  gatewayPaymentId: string;
  outcome: ChargeOutcome;
  /** Pix: o copia e cola e o vencimento. */
  pixCopyPaste: string | null;
  dueAt: Date | null;
  cardLast4: string | null;
  failureReason: string | null;
  nextAction: NextAction;
}

export type GatewayTransferStatus = 'processing' | 'paid' | 'failed';

export interface GatewayTransfer {
  externalReference: string;
  gatewayTransferId: string;
  status: GatewayTransferStatus;
  failureReason: string | null;
}

/** Tipo do evento do webhook, já traduzido (RN09; B2-15). */
export const GATEWAY_EVENT_TYPES = [
  'charge.confirmed',
  'charge.received',
  'charge.refused',
  'charge.overdue',
  'charge.canceled',
  'charge.refunded',
  'charge.refund_failed',
  'charge.disputed',
  'charge.dispute_won',
  'charge.dispute_lost',
  'transfer.paid',
  'transfer.failed',
] as const;
export type GatewayEventType = (typeof GATEWAY_EVENT_TYPES)[number];

/**
 * O evento normalizado (B2-15). É também a lista de campos permitidos do
 * `GatewayEvent.payload` (RN02; B2-13): nada de nome, CPF ou cartão.
 */
export interface GatewayWebhookEvent {
  gatewayEventId: string;
  type: GatewayEventType;
  externalReference: string | null;
  gatewayPaymentId: string | null;
  chargedCents: number | null;
  feeCents: number | null;
  netCents: number | null;
}

/**
 * O webhook conferido: assinatura inválida, corpo que não se entende, evento
 * autenticado que o Kore não usa (decisão 511(4)) ou que usa e veio sem o id ou
 * sem a cobrança (decisão 514), ou o evento.
 */
export type WebhookVerification =
  | { kind: 'invalid_signature' }
  | { kind: 'malformed' }
  | { kind: 'ignored'; eventType: string }
  | { kind: 'incomplete'; eventType: string }
  | { kind: 'event'; event: GatewayWebhookEvent };

/** O gateway não respondeu (timeout, rede, 5xx): quem chama decide tentar de novo. */
export class GatewayUnavailableError extends Error {
  constructor(message = 'O gateway de pagamento não respondeu.') {
    super(message);
    this.name = 'GatewayUnavailableError';
  }
}

/**
 * O gateway entendeu e recusou o pedido: nada foi feito, e repetir igual não
 * resolve. Quem cobra responde como gateway fora do ar e avisa o Admin.
 */
export class GatewayRefusedError extends GatewayUnavailableError {
  constructor(
    /** Só os códigos do gateway, nunca a descrição. */
    readonly codes: string[],
    message = 'O gateway de pagamento recusou o pedido.',
  ) {
    super(message);
    this.name = 'GatewayRefusedError';
  }
}

/** A cobrança Pix existe, mas o copia e cola não veio: o id precisa ser gravado. */
export class PixCodeUnavailableError extends GatewayUnavailableError {
  constructor(readonly charge: { gatewayPaymentId: string; dueAt: Date }) {
    super('A cobrança Pix existe, mas o código não veio.');
    this.name = 'PixCodeUnavailableError';
  }
}

/**
 * A cota do gateway acabou (429): repetir agora só piora. Quem faz muitas
 * chamadas para a rodada e continua depois (decisão 515(3)).
 */
export class GatewayRateLimitedError extends GatewayUnavailableError {
  constructor() {
    super('O gateway de pagamento recusou por excesso de chamadas.');
    this.name = 'GatewayRateLimitedError';
  }
}

export interface PaymentGateway {
  readonly name: 'local' | 'asaas';

  /** O cliente do pagador (B2-11). O CPF inteiro só vai ao gateway (RN02). */
  createCustomer(input: { name: string; taxId: string }): Promise<{ customerId: string }>;

  /** PixCodeUnavailableError quando a cobrança existe e só o código faltou. */
  chargePix(input: {
    customerId: string;
    externalReference: string;
    amountCents: number;
    dueAt: Date;
    description: string;
  }): Promise<ChargeResult>;

  /** O total já com os juros de 7x a 12x; o gateway divide (Preço RN01). */
  chargeCard(input: {
    customerId: string;
    externalReference: string;
    amountCents: number;
    installments: number;
    cardToken: string | null;
    description: string;
  }): Promise<ChargeResult>;

  /** Cancelar o Pix pendente (RN07): se já foi pago, diz que já foi pago. */
  cancelCharge(input: {
    gatewayPaymentId: string;
  }): Promise<{ result: 'canceled' | 'already_paid' }>;

  /** Pedir o estorno do total (Pagamentos e arrependimento RN04). */
  refundCharge(input: { gatewayPaymentId: string }): Promise<{ result: 'requested' | 'refunded' }>;

  /** A consulta pela referência do Kore, que vale mesmo sem o id do gateway (B2-1). */
  getCharge(input: { externalReference: string }): Promise<GatewayCharge | null>;

  /**
   * O copia e cola de uma cobrança que já existe, quando ele não veio na
   * criação (RN03, passo 3). `expiresAt` só quando o gateway diz.
   */
  getPixCode(input: {
    gatewayPaymentId: string;
  }): Promise<{ pixCopyPaste: string; expiresAt: Date | null } | null>;

  /** As filas de webhook que o gateway parou por falhas de entrega (RN09). */
  interruptedWebhooks(): Promise<{ id: string }[]>;

  /** As cobranças criadas no período, para a reconciliação diária (RN11). */
  listCharges(input: { from: Date; to: Date }): Promise<GatewayCharge[]>;

  /** Pix de saída idempotente pela referência do repasse (Repasse RN05). */
  sendPixTransfer(input: {
    externalReference: string;
    amountCents: number;
    pixKey: string;
    pixKeyType: 'cpf' | 'cnpj' | 'email' | 'phone' | 'random';
  }): Promise<GatewayTransfer>;

  getPixTransfer(input: { externalReference: string }): Promise<GatewayTransfer | null>;

  verifyWebhook(input: {
    headers: Record<string, string | string[] | undefined>;
    rawBody: Buffer;
  }): WebhookVerification;

  /** Backoffice › Configurações › Testar a conexão (Backoffice - cobrança). */
  testConnection(): Promise<{ ok: boolean }>;
}

export const PAYMENT_GATEWAY = Symbol('PaymentGateway');
