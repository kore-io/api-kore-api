import { Inject, Injectable, Logger } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import {
  PAYMENT_LEDGER,
  type PaymentLedger,
} from '@/modules/billing/application/ports/payment-ledger.port';
import {
  GATEWAY_EVENT_QUEUE,
  type GatewayEventQueue,
} from '@/modules/billing/application/ports/gateway-event.queue.port';
import {
  GATEWAY_EVENT_STORE,
  type GatewayEventStore,
} from '@/modules/billing/application/ports/gateway-event.store.port';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';

const logger = new Logger('ReceiveGatewayWebhook');

export type WebhookReceipt =
  | { kind: 'unknown_gateway' }
  | { kind: 'invalid_signature' }
  | { kind: 'malformed' }
  | { kind: 'ignored' }
  | { kind: 'incomplete' }
  | { kind: 'recorded'; eventId: string; duplicate: boolean };

/**
 * O webhook do gateway (Publicar e pagar RN09; decisão 230, risco 1):
 * 1. a assinatura antes de tudo; inválida, nada é gravado;
 * 2. o evento autenticado que o Kore não usa é ignorado com 200: a recusa
 *    repetida para a fila do gateway (decisão 511(4)). O que usa e veio sem o
 *    id ou sem a cobrança também recebe 200, e abre um alerta, um por vez, só
 *    com o nome do evento (decisão 514);
 * 3. grava o GatewayEvent (único por gateway e id); se o banco falhar, o erro
 *    sobe e a resposta é 5xx, para o gateway reenviar;
 * 4. põe na fila com id fixo. Se a fila falhar, o evento já está gravado e a
 *    rotina de 5 minutos o repõe (B2-5). O evento repetido ainda não
 *    processado também volta à fila.
 */
@Injectable()
export class ReceiveGatewayWebhook {
  constructor(
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(GATEWAY_EVENT_STORE) private readonly events: GatewayEventStore,
    @Inject(GATEWAY_EVENT_QUEUE) private readonly queue: GatewayEventQueue,
    @Inject(PAYMENT_LEDGER) private readonly ledger: Pick<PaymentLedger, 'openAlert'>,
    private readonly transaction: BackofficeTransaction,
  ) {}

  async execute({
    gateway,
    headers,
    rawBody,
    now,
  }: {
    gateway: string;
    headers: Record<string, string | string[] | undefined>;
    rawBody: Buffer;
    now: Date;
  }): Promise<WebhookReceipt> {
    if (gateway !== this.gateway.name) return { kind: 'unknown_gateway' };
    const verification = this.gateway.verifyWebhook({ headers, rawBody });
    if (verification.kind === 'ignored') {
      logger.warn(`Evento do gateway ignorado (${safeEventType(verification.eventType)}).`);
      return { kind: 'ignored' };
    }
    if (verification.kind === 'incomplete') {
      const eventType = safeEventType(verification.eventType);
      logger.warn(`Evento do gateway incompleto (${eventType}).`);
      // Se o alerta não grava, o erro sobe e o gateway reenvia.
      await this.transaction.run(() =>
        this.ledger.openAlert({
          type: 'webhook_failure',
          weddingId: null,
          entityType: 'gateway',
          entityId: this.gateway.name,
          data: { reason: 'incomplete_event', eventType },
        }),
      );
      return { kind: 'incomplete' };
    }
    if (verification.kind === 'malformed')
      logger.warn('Corpo ilegível do gateway, com o segredo certo: a recusa conta para a fila.');
    if (verification.kind !== 'event') return verification;
    const { event } = verification;
    const stored = await this.events.record({ gateway: this.gateway.name, event, now });
    if (stored.processedAt === null) {
      try {
        await this.queue.enqueue({
          eventId: stored.id,
          gateway: this.gateway.name,
          gatewayEventId: event.gatewayEventId,
        });
      } catch (error) {
        // Gravado: a rotina de 5 minutos repõe (B2-5).
        logger.warn(`Evento gravado e fora da fila (${(error as Error).name}).`);
      }
    }
    return { kind: 'recorded', eventId: stored.id, duplicate: !stored.created };
  }
}

/** O nome vem de fora: só vai ao log se tiver forma de nome de evento. */
function safeEventType(eventType: string): string {
  return /^[A-Za-z_.]{1,64}$/.test(eventType) ? eventType : 'nome inválido';
}
