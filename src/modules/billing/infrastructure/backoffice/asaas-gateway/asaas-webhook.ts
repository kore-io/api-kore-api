import type {
  GatewayEventType,
  WebhookVerification,
} from '@/modules/billing/application/ports/payment-gateway.port';
import { sameSecret } from '../same-secret';

/** O cabeçalho em que o Asaas manda o `authToken` do webhook. */
export const ASAAS_WEBHOOK_TOKEN_HEADER = 'asaas-access-token';

/**
 * Os eventos de cobrança que o Kore usa, e o tipo normalizado de cada um
 * (Publicar e pagar RN09). O evento só dispara a consulta, que é a fonte; por
 * isso o CONFIRMED do Pix em bloqueio cautelar entra aqui sem publicar nada.
 *
 * Os de transferência ficam de fora até o PR do repasse: o aviso do Asaas não
 * traz a referência do Kore, e o repasse está desligado (decisão 511(1) e (6)).
 */
const CHARGE_EVENTS: ReadonlyMap<string, GatewayEventType> = new Map([
  ['PAYMENT_CONFIRMED', 'charge.confirmed'],
  ['PAYMENT_RECEIVED', 'charge.received'],
  ['PAYMENT_CREDIT_CARD_CAPTURE_REFUSED', 'charge.refused'],
  ['PAYMENT_REPROVED_BY_RISK_ANALYSIS', 'charge.refused'],
  ['PAYMENT_OVERDUE', 'charge.overdue'],
  ['PAYMENT_DELETED', 'charge.canceled'],
  ['PAYMENT_REFUNDED', 'charge.refunded'],
  ['PAYMENT_REFUND_DENIED', 'charge.refund_failed'],
  ['PAYMENT_CHARGEBACK_REQUESTED', 'charge.disputed'],
  ['PAYMENT_CHARGEBACK_DISPUTE', 'charge.disputed'],
  ['PAYMENT_AWAITING_CHARGEBACK_REVERSAL', 'charge.dispute_won'],
]);

/**
 * O webhook do Asaas: o segredo antes de tudo, e só os campos permitidos (RN02;
 * B2-13). Evento autenticado que o Kore não usa é ignorado, e não recusado:
 * 15 falhas seguidas interrompem a fila do Asaas (decisão 511(4)).
 * https://docs.asaas.com/docs/webhook-para-cobrancas
 */
export function verifyAsaasWebhook({
  headers,
  rawBody,
  webhookSecret,
}: {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
  webhookSecret: string;
}): WebhookVerification {
  const received = headers[ASAAS_WEBHOOK_TOKEN_HEADER];
  if (typeof received !== 'string' || !sameSecret(received, webhookSecret)) {
    return { kind: 'invalid_signature' };
  }
  const body = parseObject(rawBody);
  if (!body || typeof body.event !== 'string' || body.event.length === 0) {
    return { kind: 'malformed' };
  }
  const type = CHARGE_EVENTS.get(body.event);
  if (!type) return { kind: 'ignored', eventType: body.event };

  const payment = asObject(body.payment);
  const gatewayEventId = textOrNull(body.id);
  const gatewayPaymentId = textOrNull(payment?.id);
  if (!payment || !gatewayEventId || !gatewayPaymentId)
    return { kind: 'incomplete', eventType: body.event };
  return {
    kind: 'event',
    event: {
      gatewayEventId,
      type,
      externalReference: textOrNull(payment.externalReference),
      gatewayPaymentId,
      ...amounts({ type, payment }),
    },
  };
}

/**
 * Os valores só valem no pagamento à vista. No parcelado, cada parcela é uma
 * cobrança, e a porta nunca informa o valor da parcela como total (B2-7).
 */
function amounts({ type, payment }: { type: GatewayEventType; payment: Record<string, unknown> }): {
  chargedCents: number | null;
  feeCents: number | null;
  netCents: number | null;
} {
  const paid = type === 'charge.confirmed' || type === 'charge.received';
  if (!paid || textOrNull(payment.installment)) {
    return { chargedCents: null, feeCents: null, netCents: null };
  }
  const chargedCents = reaisToCents(payment.value);
  const netCents = reaisToCents(payment.netValue);
  return {
    chargedCents,
    feeCents: chargedCents !== null && netCents !== null ? chargedCents - netCents : null,
    netCents,
  };
}

/** O Asaas manda reais com decimais; o Kore guarda centavos. */
function reaisToCents(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null;
}

function parseObject(rawBody: Buffer): Record<string, unknown> | null {
  try {
    return asObject(JSON.parse(rawBody.toString('utf8')));
  } catch {
    return null;
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
