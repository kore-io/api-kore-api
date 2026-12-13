import {
  GatewayRateLimitedError,
  GatewayRefusedError,
  GatewayUnavailableError,
} from '@/modules/billing/application/ports/payment-gateway.port';

/** Quantas consultas seguidas sem resposta dizem que o gateway está fora (decisão 515(3)). */
export const OUTAGE_AFTER_FAILURES = 5;

/** As falhas seguidas do gateway numa rodada, e se ela parou. */
export interface GatewayRound {
  /** Ausente: a última consulta teve resposta. */
  unanswered?: number;
  stopped?: boolean;
}

/**
 * Conta a falha na rodada: sem cota, para já; sem resposta, para na quinta
 * seguida. A falha isolada, a recusa (o gateway respondeu) e o erro do próprio
 * Kore não param nada.
 */
export function countGatewayFailure({
  round,
  error,
}: {
  round: GatewayRound;
  error: unknown;
}): void {
  const silent =
    error instanceof GatewayUnavailableError && !(error instanceof GatewayRefusedError);
  round.unanswered = silent ? (round.unanswered ?? 0) + 1 : undefined;
  if (error instanceof GatewayRateLimitedError || (round.unanswered ?? 0) >= OUTAGE_AFTER_FAILURES)
    round.stopped = true;
}
