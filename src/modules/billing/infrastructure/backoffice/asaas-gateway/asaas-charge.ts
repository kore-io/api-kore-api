import { z } from 'zod';
import {
  type GatewayCharge,
  type GatewayChargeStatus,
  GatewayUnavailableError,
} from '@/modules/billing/application/ports/payment-gateway.port';

/** O que o Kore lê da cobrança do Asaas; campo novo é ignorado. */
const asaasPaymentSchema = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  billingType: z.string(),
  value: z.number().nonnegative(),
  netValue: z.number().nullish(),
  externalReference: z.string().nullish(),
  installment: z.string().nullish(),
  deleted: z.boolean().nullish(),
  refunds: z.array(z.object({ status: z.string(), value: z.number() })).nullish(),
});
export type AsaasPayment = z.infer<typeof asaasPaymentSchema>;

const asaasPageSchema = z.object({ hasMore: z.boolean(), data: z.array(asaasPaymentSchema) });

/** Lê uma cobrança; a resposta que não se entende vale como sem resposta. */
export function parseAsaasPayment(body: unknown): AsaasPayment {
  return parse({ schema: asaasPaymentSchema, body });
}

export function parseAsaasPage(body: unknown): { hasMore: boolean; data: AsaasPayment[] } {
  return parse({ schema: asaasPageSchema, body });
}

export function parse<T>({ schema, body }: { schema: z.ZodType<T>; body: unknown }): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new GatewayUnavailableError('A resposta do Asaas não foi entendida.');
  return result.data;
}

/**
 * O estado da cobrança Pix (decisões 511(3) e 513). Só `RECEIVED` é pago: o
 * `CONFIRMED` do Pix é o bloqueio cautelar, com o dinheiro ainda retido. Só é
 * estornada a devolvida inteira e concluída. O cartão, o parcelado, o estorno
 * parcial ou em andamento, a contestação e qualquer estado novo são `unknown`.
 */
export function chargeStatusOf(payment: AsaasPayment): GatewayChargeStatus {
  if (payment.billingType !== 'PIX' || payment.installment) return 'unknown';
  switch (payment.status) {
    case 'PENDING':
      return payment.deleted ? 'canceled' : 'pending';
    case 'OVERDUE':
      return payment.deleted ? 'canceled' : 'overdue';
    case 'CONFIRMED':
    case 'AWAITING_RISK_ANALYSIS':
      return 'under_review';
    case 'RECEIVED':
      // Com estorno aberto ou feito, parte do dinheiro pode já ter voltado.
      return (payment.refunds ?? []).some((refund) => refund.status !== 'CANCELLED')
        ? 'unknown'
        : 'confirmed';
    case 'REFUNDED':
      return refundedCents(payment) >= reaisToCents(payment.value) ? 'refunded' : 'unknown';
    default:
      return 'unknown';
  }
}

/** O que o Asaas já devolveu: só os estornos concluídos. */
function refundedCents(payment: AsaasPayment): number {
  return sum(
    (payment.refunds ?? [])
      .filter((refund) => refund.status === 'DONE')
      .map((refund) => reaisToCents(refund.value)),
  );
}

/** Quando há mais de uma cobrança para a mesma referência, a que fala por todas. */
const PRECEDENCE: GatewayChargeStatus[] = [
  'confirmed',
  'unknown',
  'under_review',
  'pending',
  'overdue',
  'refunded',
  'canceled',
];

/**
 * A cobrança do Kore a partir das cobranças do Asaas com a mesma referência.
 * O normal é uma só. Duas recebidas somam o total, e a diferença vira o alerta
 * de valor (Publicar e pagar RN09).
 */
export function toGatewayCharge(payments: AsaasPayment[]): GatewayCharge | null {
  for (const status of PRECEDENCE) {
    const matching = payments.filter((payment) => chargeStatusOf(payment) === status);
    if (matching.length === 0) continue;
    const paid = status === 'confirmed';
    const chargedCents = paid ? sum(matching.map((payment) => reaisToCents(payment.value))) : null;
    const netCents =
      paid && matching.every((payment) => typeof payment.netValue === 'number')
        ? sum(matching.map((payment) => reaisToCents(payment.netValue as number)))
        : null;
    return {
      gatewayPaymentId: matching[0].id,
      externalReference: matching[0].externalReference ?? '',
      status,
      chargedCents,
      feeCents: chargedCents !== null && netCents !== null ? chargedCents - netCents : null,
      netCents,
      cardLast4: null,
      failureReason: null,
      disputeDeadline: null,
      // O cartão pelo Asaas espera o sandbox (decisão 511).
      installments: [],
    };
  }
  return null;
}

/** O Asaas usa reais com decimais; o Kore, centavos inteiros. */
export function reaisToCents(value: number): number {
  return Math.round(value * 100);
}

export function centsToReais(cents: number): number {
  return cents / 100;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
