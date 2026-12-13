import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '@/shared/config/app-config.service';
import type { GatewayEventType } from '@/modules/billing/application/ports/payment-gateway.port';
import {
  LOCAL_WEBHOOK_TOKEN_HEADER,
  localInstallments,
  type LocalWebhookBody,
} from '@/modules/billing/infrastructure/backoffice/local-gateway/local-payment-gateway';
import { LocalGatewayStore } from '@/modules/billing/infrastructure/backoffice/local-gateway/local-gateway.store';
import { DEV_CHARGE_EVENTS, type DevPaymentEvent } from './dev-payment-events';
import { ProcessGatewayEvent } from './process-gateway-event.use-case';
import { ReceiveGatewayWebhook } from './receive-gateway-webhook.use-case';

export type DevEventResult =
  { kind: 'not_found' } | { kind: 'emitted'; gatewayEventId: string; deliveries: number };

/**
 * A rota dev (Publicar e pagar RN15; RN21): muda o estado no gateway local e
 * dispara o mesmo evento que o webhook mandaria, pelo mesmo caminho (grava o
 * GatewayEvent e vai à fila). `repeat` reenvia o mesmo evento (mesmo id). Em
 * seguida processa em linha e só então responde, para o teste e o Bruno
 * verem o efeito sem esperar a fila; o job da fila acha o evento processado.
 * `failNextGatewayCall`: a próxima chamada à porta sobre este pagamento (ou
 * repasse) não responde (B2-15); com o escopo, o teste e o Bruno não atingem
 * as chamadas de outro pagamento.
 * `pix-code-missing` e `pix-code-arrived` tiram e devolvem o copia e cola do
 * pendente, sem webhook (decisão 516(2)); sem o segundo, a rotina o completa.
 * `installment-received` põe uma parcela do cartão na conta agora (sem número, a
 * próxima que falta), e `installment-delayed` a impede de entrar sozinha na data
 * prevista, sem webhook (decisão 524(9)).
 */
@Injectable()
export class EmitDevPaymentEvent {
  constructor(
    private readonly store: LocalGatewayStore,
    private readonly receive: ReceiveGatewayWebhook,
    private readonly processEvent: ProcessGatewayEvent,
    private readonly config: AppConfigService,
  ) {}

  async execute({
    id,
    event,
    amountCents,
    repeat = 1,
    failNextGatewayCall = false,
    installment,
    now,
  }: {
    /** O Payment (eventos de cobrança) ou o Payout (payout-*), pela referência. */
    id: string;
    event: DevPaymentEvent;
    amountCents?: number;
    repeat?: number;
    failNextGatewayCall?: boolean;
    /** A parcela dos eventos installment-*. */
    installment?: number;
    now: Date;
  }): Promise<DevEventResult> {
    if (event === 'pix-code-missing' || event === 'pix-code-arrived') {
      const changed = await this.store.setPendingPixCode({
        paymentId: id,
        present: event === 'pix-code-arrived',
      });
      return changed
        ? { kind: 'emitted', gatewayEventId: `evt_local_${randomUUID()}`, deliveries: 0 }
        : { kind: 'not_found' };
    }
    if (event === 'installment-received' || event === 'installment-delayed') {
      const changed = await this.markInstallment({ id, event, installment, now });
      if (!changed) return { kind: 'not_found' };
      if (event === 'installment-delayed')
        return { kind: 'emitted', gatewayEventId: `evt_local_${randomUUID()}`, deliveries: 0 };
    }
    const body =
      event === 'installment-received'
        ? await this.chargeEvent({ id, type: 'charge.received' })
        : await this.applyToGateway({ id, event, amountCents, now });
    if (!body) return { kind: 'not_found' };

    const eventIds = new Set<string>();
    for (let delivery = 0; delivery < repeat; delivery++) {
      const receipt = await this.receive.execute({
        gateway: 'local',
        headers: {
          [LOCAL_WEBHOOK_TOKEN_HEADER]: this.config.get({ key: 'PAYMENT_WEBHOOK_SECRET' }),
        },
        rawBody: Buffer.from(JSON.stringify(body)),
        now,
      });
      if (receipt.kind !== 'recorded') throw new Error(`Rota dev: webhook ${receipt.kind}.`);
      eventIds.add(receipt.eventId);
      for (const eventId of eventIds) await this.processEvent.execute({ eventId, now });
    }
    if (failNextGatewayCall) await this.store.failNextCalls({ count: 1, scope: id });
    return { kind: 'emitted', gatewayEventId: body.id, deliveries: repeat };
  }

  /** Só a parcela de uma cobrança no cartão já confirmada; a que entrou não muda. */
  private async markInstallment({
    id,
    event,
    installment,
    now,
  }: {
    id: string;
    event: 'installment-received' | 'installment-delayed';
    installment?: number;
    now: Date;
  }): Promise<boolean> {
    const charge = await this.store.chargeByReference({ externalReference: id });
    if (!charge) return false;
    const installments = localInstallments({
      row: charge,
      marks: await this.store.installmentsOf({ chargeIds: [charge.id] }),
      now,
    });
    const target = installments.find(
      ({ number, receivedAt }) =>
        receivedAt === null && (installment === undefined || number === installment),
    );
    // Repetir a entrada de uma parcela que já entrou reenvia o evento, sem mudar nada.
    if (!target)
      return (
        event === 'installment-received' &&
        installments.some(({ number }) => number === installment)
      );
    await this.store.markInstallment({
      chargeId: charge.id,
      number: target.number,
      receivedAt: event === 'installment-received' ? now : null,
    });
    return true;
  }

  private async chargeEvent({
    id,
    type,
  }: {
    id: string;
    type: GatewayEventType;
  }): Promise<LocalWebhookBody | null> {
    const charge = await this.store.chargeByReference({ externalReference: id });
    return charge
      ? {
          id: `evt_local_${randomUUID()}`,
          type,
          externalReference: charge.external_reference,
          gatewayPaymentId: charge.id,
          chargedCents: charge.charged_cents,
          feeCents: charge.fee_cents,
          netCents: charge.net_cents,
        }
      : null;
  }

  private async applyToGateway({
    id,
    event,
    amountCents,
    now,
  }: {
    id: string;
    event: Exclude<
      DevPaymentEvent,
      'pix-code-missing' | 'pix-code-arrived' | 'installment-received' | 'installment-delayed'
    >;
    amountCents?: number;
    now: Date;
  }): Promise<LocalWebhookBody | null> {
    const eventId = `evt_local_${randomUUID()}`;
    if (event === 'payout-paid' || event === 'payout-failed') {
      const transfer = await this.store.transferByReference({ externalReference: id });
      if (!transfer) return null;
      const paid = event === 'payout-paid';
      await this.store.updateTransfer({
        externalReference: id,
        status: paid ? 'paid' : 'failed',
        failureReason: paid ? null : 'pix_key_not_found',
      });
      return {
        id: eventId,
        type: paid ? 'transfer.paid' : 'transfer.failed',
        externalReference: id,
        gatewayPaymentId: transfer.id,
        chargedCents: null,
        feeCents: null,
        netCents: null,
      };
    }
    const charge = await this.store.chargeByReference({ externalReference: id });
    if (!charge) return null;
    const { status, type } = DEV_CHARGE_EVENTS[event];
    const confirming = event === 'confirm';
    await this.store.updateCharge({
      id: charge.id,
      status,
      chargedCents: confirming ? (amountCents ?? charge.amount_cents) : undefined,
      failureReason:
        event === 'fail' ? 'card_declined' : event === 'refund-failed' ? 'refund_refused' : null,
      // A contestação local tem 10 dias de prazo para a defesa (RN06).
      ...(event === 'dispute'
        ? { disputeDeadline: new Date(now.getTime() + 10 * 86_400_000).toISOString().slice(0, 10) }
        : {}),
    });
    const updated = await this.store.chargeById({ id: charge.id });
    return {
      id: eventId,
      type,
      externalReference: charge.external_reference,
      gatewayPaymentId: charge.id,
      chargedCents: updated?.charged_cents ?? null,
      feeCents: updated?.fee_cents ?? null,
      netCents: updated?.net_cents ?? null,
    };
  }
}
