import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import { PLANNER_COMMISSIONS_PATH } from '@/modules/notifications/application/rsvp-emails.use-cases';
import {
  PayoutAmountMismatchError,
  PayoutHasHeldCommissionError,
  PayoutNotFailedError,
  PayoutNotFoundError,
  PayoutPaymentsDisabledError,
  PayoutPixKeyChangePendingError,
  PayoutReferrerBlockedError,
  PayoutStatusConflictError,
} from '@/modules/billing/domain/payout.errors';
import { canRetryPayout } from '@/modules/billing/domain/payouts/payout-release';
import { countGatewayFailure, type GatewayRound } from '../gateway-outage';
import {
  acceptedTooLongAgo,
  type PayoutStuckReason,
  prevailingStuckReason,
} from '@/modules/billing/domain/payouts/payout-failure-reason';
import {
  closingPayoutPaidEmail,
  payoutPaidEmail,
} from '@/modules/billing/infrastructure/mail/templates/payout.email';
import {
  GatewayUnavailableError,
  PAYMENT_GATEWAY,
  type GatewayTransfer,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import {
  PAYOUT_LEDGER,
  type LockedPayout,
  type PayoutLedger,
} from '@/modules/billing/application/ports/payout-ledger.port';
import {
  PAYOUT_TRANSFER_QUEUE,
  type PayoutTransferQueue,
} from '@/modules/billing/application/ports/payout-transfer-queue.port';

const logger = new Logger('PayoutTransfers');
const PIX_KEY_CONTEXT = { table: 'referrer_pix_keys', column: 'key_encrypted' };

export type PayoutSyncResult = 'paid' | 'failed' | 'pending' | 'unchanged' | 'not_found';

/** Os repasses por resultado; `stopped` quando o gateway parou a rodada (515(3)). */
export type PayoutReconciliationTally = Record<PayoutSyncResult, number> & GatewayRound;

/**
 * O repasse sem resultado: fica em processamento, com o erro e o alerta, pelo
 * motivo de maior risco deste processamento (decisão 516(4)). Só o repasse ainda
 * em processamento: o webhook pode tê-lo concluído nesse meio-tempo.
 */
function recordStuck({
  transaction,
  ledger,
  payoutId,
  reason: next,
  now,
}: {
  transaction: BackofficeTransaction;
  ledger: PayoutLedger;
  payoutId: string;
  reason: PayoutStuckReason;
  now: Date;
}): Promise<PayoutSyncResult> {
  return transaction.run(async () => {
    const payout = await ledger.lock({ payoutId });
    if (payout?.status !== 'processing') return 'unchanged';
    await markStuckWithAlert({ ledger, payout, next, now });
    return 'pending';
  });
}

/** Com a linha travada: o erro no repasse e o alerta, pelo motivo que prevalece. */
async function markStuckWithAlert({
  ledger,
  payout,
  next,
  now,
}: {
  ledger: PayoutLedger;
  payout: LockedPayout;
  next: PayoutStuckReason;
  now: Date;
}): Promise<void> {
  const reason = prevailingStuckReason({
    current: payout.lastError,
    next,
    accepted: payout.transferAcceptedAt !== null,
  });
  await ledger.markStuck({ payoutId: payout.id, error: reason, now });
  await ledger.openFailedAlert({ payoutId: payout.id, reason });
}

/**
 * O estado do Pix de saída aplicado ao repasse (Repasse RN05), pela
 * consulta, nunca pelo evento sozinho: pago → paid, as comissões pagas e o
 * "Repasse pago"; falha definitiva → requested e o alerta payout_failed;
 * pendente → guarda desde quando o Pix foi aceito. O aceito e o pago resolvem o
 * alerta aberto, na mesma transação; o aceito há mais de 24 horas sem desfecho o
 * abre de novo (decisão 517). Só mexe no repasse em processamento.
 */
@Injectable()
export class SyncPayout {
  private readonly appUrl: string;

  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(PAYOUT_LEDGER) private readonly ledger: PayoutLedger,
    @Inject(EMAIL_OUTBOX) private readonly outbox: EmailOutbox,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' }).replace(/\/+$/, '');
  }

  async execute({
    payoutId,
    transfer,
    now,
  }: {
    payoutId: string;
    transfer: GatewayTransfer;
    now: Date;
  }): Promise<PayoutSyncResult> {
    return this.transaction.run(async () => {
      const payout = await this.ledger.lock({ payoutId });
      if (!payout) return 'not_found';
      if (payout.status !== 'processing') return 'unchanged';
      if (transfer.status === 'paid') {
        // O destinatário antes do pago: o pago pode apagar o e-mail guardado de quem já saiu.
        // Sem e-mail (a conta em lápide, sem o guardado), o aviso não sai, e o pago fica:
        // o Pix já saiu, e nada daqui desfaz o repasse (Conta RN15; Crivo, C3).
        const recipient = await this.ledger.recipient({ userId: payout.referrerUserId });
        await this.ledger.markPaid({ payoutId, transferId: transfer.gatewayTransferId, now });
        await this.ledger.resolveFailedAlert({ payoutId, now });
        const { email: to, firstName, accountClosed } = recipient;
        if (to) {
          // Quem já saiu, por qualquer repasse: o e-mail 12, sem botão (499(1)).
          const message = accountClosed
            ? closingPayoutPaidEmail({
                to,
                firstName,
                lastToCome: await this.ledger.lastClosingPayoutToCome({
                  referrerId: payout.referrerId,
                  isClosing: payout.isClosing,
                  now,
                }),
              })
            : payoutPaidEmail({
                to,
                firstName,
                url: `${this.appUrl}${PLANNER_COMMISSIONS_PATH}`,
              });
          this.transaction.schedule(() => this.outbox.enqueue({ message, priority: 'default' }));
        }
        return 'paid';
      }
      if (transfer.status === 'failed') {
        const reason = transfer.failureReason ?? 'failed';
        await this.ledger.markFailed({ payoutId, reason, now });
        await this.ledger.openFailedAlert({ payoutId, reason });
        return 'failed';
      }
      const acceptedAt = payout.transferAcceptedAt ?? now;
      if (acceptedTooLongAgo({ acceptedAt, now }))
        await markStuckWithAlert({
          ledger: this.ledger,
          payout,
          next: 'gateway_unavailable',
          now,
        });
      else {
        await this.ledger.markAccepted({ payoutId, acceptedAt });
        await this.ledger.resolveFailedAlert({ payoutId, now });
      }
      return 'pending';
    });
  }
}

/**
 * Pagar (Repasse RN05; a ação do Admin, cuja rota é do PR do backoffice): na
 * transação, confere a chave do ambiente, o indicador, a troca da chave e o
 * valor (B7-3), e passa a processing; o Pix sai depois do commit, pelo job
 * (G1).
 */
@Injectable()
export class PayPayout {
  private readonly enabled: boolean;

  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(PAYOUT_LEDGER) private readonly ledger: PayoutLedger,
    @Inject(PAYOUT_TRANSFER_QUEUE) private readonly queue: PayoutTransferQueue,
    config: AppConfigService,
  ) {
    this.enabled = config.get({ key: 'PAYOUTS_ENABLED' });
  }

  /**
   * O `Idempotency-Key` (Backoffice - cobrança, Contrato de API; decisão 259(3)):
   * o mesmo pedido repetido depois do Pagar responde com o estado atual do
   * repasse, sem outro Pix; outra chave no repasse que já saiu de requested (a
   * segunda aba) é 409. Depois de uma falha definitiva o repasse volta a
   * requested, e aí a mesma chave paga de novo (um Pix novo, com a mesma
   * referência no gateway).
   */
  async execute({
    payoutId,
    adminUserId,
    idempotencyKey,
    now,
  }: {
    payoutId: string;
    adminUserId: string;
    idempotencyKey: string;
    now: Date;
  }): Promise<LockedPayout['status']> {
    if (!this.enabled) throw new PayoutPaymentsDisabledError();
    return this.transaction.run(async () => {
      const payout = await this.ledger.lock({ payoutId });
      if (!payout) throw new PayoutNotFoundError();
      if (payout.status !== 'requested') {
        if (await this.ledger.paidWithKey({ payoutId, idempotencyKey })) return payout.status;
        throw new PayoutStatusConflictError(payout.status, 'requested');
      }
      // O repasse de encerramento é de quem saiu: o indicador está inativo (Conta RN15).
      const open =
        payout.referrerStatus === 'active' ||
        (payout.isClosing && payout.referrerStatus === 'inactive');
      if (!open) throw new PayoutReferrerBlockedError();
      if (payout.pixKeyChangePending) throw new PayoutPixKeyChangePendingError();
      // Defesa em profundidade (RN05; Repasse RN06): a bloqueada ou retida não sai no Pix.
      if (payout.heldCommissions > 0) throw new PayoutHasHeldCommissionError();
      if (payout.amountCents !== payout.itemsCents)
        throw new PayoutAmountMismatchError(payout.amountCents, payout.itemsCents);
      // A ação que tira dinheiro do Kore fica no log (Backoffice - cobrança RN01; D19).
      await this.ledger.markProcessing({
        payoutId,
        paidByUserId: adminUserId,
        idempotencyKey,
        now,
      });
      this.transaction.schedule(() => this.queue.enqueue({ payoutId }));
      return 'processing' as const;
    });
  }
}

/**
 * O job do Pix de saída: consulta pela referência antes de mandar (o mesmo
 * repasse nunca manda dois Pix), manda para a chave do pedido e aplica o
 * resultado. Sem resposta (timeout, rede, 5xx), ou sem decifrar a chave (o KMS
 * fora): fica em processamento, com o erro e o alerta payout_failed, e só o
 * Admin tenta de novo (B7-2).
 */
@Injectable()
export class SendPayoutTransfer {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(PAYOUT_LEDGER) private readonly ledger: PayoutLedger,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
    private readonly sync: SyncPayout,
  ) {}

  async execute({ payoutId, now }: { payoutId: string; now: Date }): Promise<PayoutSyncResult> {
    const payout = await this.transaction.run(() => this.ledger.lock({ payoutId }));
    if (!payout) return 'not_found';
    if (payout.status !== 'processing') return 'unchanged';
    let transfer: GatewayTransfer | null;
    try {
      transfer = await this.gateway.getPixTransfer({ externalReference: payout.externalRef });
    } catch (error) {
      return this.unanswered({ payoutId, error, now });
    }
    if (!transfer) {
      let pixKey: string;
      try {
        pixKey = await this.cipher.decrypt({
          ciphertext: payout.pixKey.encrypted,
          context: PIX_KEY_CONTEXT,
        });
      } catch (error) {
        // Nenhum Pix saiu desta vez: a consulta não achou, e o envio vem depois.
        logger.warn(`Chave do repasse não decifrada (${(error as Error).name}).`);
        return this.stuck({ payoutId, reason: 'pix_key_unavailable', now });
      }
      try {
        transfer = await this.gateway.sendPixTransfer({
          externalReference: payout.externalRef,
          amountCents: payout.amountCents,
          pixKey,
          pixKeyType: payout.pixKey.type,
        });
      } catch (error) {
        return this.unanswered({ payoutId, error, now });
      }
    }
    return this.sync.execute({ payoutId, transfer, now });
  }

  private async unanswered({
    payoutId,
    error,
    now,
  }: {
    payoutId: string;
    error: unknown;
    now: Date;
  }): Promise<PayoutSyncResult> {
    if (!(error instanceof GatewayUnavailableError)) throw error;
    logger.warn(`Pix de saída sem resposta (${error.name}).`);
    return this.stuck({ payoutId, reason: 'gateway_unavailable', now });
  }

  private stuck({
    payoutId,
    reason,
    now,
  }: {
    payoutId: string;
    reason: PayoutStuckReason;
    now: Date;
  }): Promise<PayoutSyncResult> {
    return recordStuck({
      transaction: this.transaction,
      ledger: this.ledger,
      payoutId,
      reason,
      now,
    });
  }
}

/**
 * Tentar de novo (Repasse RN05; a ação do Admin no repasse em processamento
 * com o alerta payout_failed aberto, decisão 355(1)):
 * primeiro consulta o gateway pela referência; achou, aplica; não achou, o
 * job manda de novo (com a mesma referência, o Pix é idempotente).
 */
@Injectable()
export class RetryPayout {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(PAYOUT_LEDGER) private readonly ledger: PayoutLedger,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(PAYOUT_TRANSFER_QUEUE) private readonly queue: PayoutTransferQueue,
    private readonly sync: SyncPayout,
  ) {}

  async execute({
    payoutId,
    adminUserId,
    now,
  }: {
    payoutId: string;
    adminUserId: string;
    now: Date;
  }): Promise<PayoutSyncResult> {
    const payout = await this.transaction.run(async () => {
      const locked = await this.ledger.lock({ payoutId });
      if (!locked) throw new PayoutNotFoundError();
      if (locked.status !== 'processing')
        throw new PayoutStatusConflictError(locked.status, 'processing');
      // Só o repasse que falhou (decisão 355(1)): o que não falhou pode pagar duas vezes.
      const openFailedAlert = await this.ledger.hasOpenFailedAlert({ payoutId });
      if (!canRetryPayout({ status: locked.status, openFailedAlert }))
        throw new PayoutNotFailedError();
      return locked;
    });
    // O gateway fora do ar na consulta sobe como GatewayUnavailableError (503), sem tocar no repasse.
    const transfer = await this.gateway.getPixTransfer({ externalReference: payout.externalRef });
    const result = transfer ? await this.sync.execute({ payoutId, transfer, now }) : 'pending';
    // Quem tentou e o que a consulta achou (Backoffice - cobrança RN01; D19).
    await this.transaction.run(() =>
      this.ledger.recordRetry({
        payoutId,
        adminUserId,
        gatewayStatus: transfer?.status ?? 'not_found',
        result,
        now,
      }),
    );
    if (!transfer) await this.queue.enqueue({ payoutId });
    return result;
  }
}

/**
 * A conciliação dos repasses em processamento (Repasse, casos de borda;
 * decisão 230, risco 5), na rodada diária: consulta cada um e aplica. O não
 * encontrado fica em processamento, com o alerta (B7-2). Sem cota ou sem
 * resposta seguida do gateway, a rodada para; a do dia seguinte confere todos de
 * novo (decisão 515(3)). O que ficou sem consulta ainda passa pela regra das 24
 * horas (517(3)).
 */
@Injectable()
export class ReconcilePayouts {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(PAYOUT_LEDGER) private readonly ledger: PayoutLedger,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly sync: SyncPayout,
  ) {}

  async execute({
    now,
    payoutId: only,
  }: {
    now: Date;
    payoutId?: string;
  }): Promise<PayoutReconciliationTally> {
    const tally: PayoutReconciliationTally = {
      paid: 0,
      failed: 0,
      pending: 0,
      unchanged: 0,
      not_found: 0,
    };
    const ids = await this.transaction.run(() =>
      this.ledger.processingPayoutIds({ payoutId: only }),
    );
    for (const payoutId of ids) {
      if (tally.stopped) {
        await this.alertIfStale({ payoutId, now });
        continue;
      }
      try {
        const payout = await this.transaction.run(() => this.ledger.lock({ payoutId }));
        if (!payout) continue;
        const transfer = await this.gateway.getPixTransfer({
          externalReference: payout.externalRef,
        });
        tally.unanswered = undefined;
        if (!transfer) {
          // Conferido com a linha travada: o webhook pode tê-lo concluído durante a consulta.
          const result = await recordStuck({
            transaction: this.transaction,
            ledger: this.ledger,
            payoutId,
            reason: 'transfer_not_found',
            now,
          });
          tally[result]++;
          continue;
        }
        tally[await this.sync.execute({ payoutId, transfer, now })]++;
      } catch (error) {
        logger.warn(`Conciliação do repasse falhou (${(error as Error).name}).`);
        countGatewayFailure({ round: tally, error });
        await this.alertIfStale({ payoutId, now });
      }
    }
    return tally;
  }

  /**
   * O repasse que a rodada não conseguiu consultar: o aceito há mais de 24 horas
   * abre o alerta do mesmo jeito, sem esperar o gateway voltar (decisão 517(3)).
   */
  private async alertIfStale({ payoutId, now }: { payoutId: string; now: Date }): Promise<void> {
    try {
      await this.transaction.run(async () => {
        const payout = await this.ledger.lock({ payoutId });
        if (payout?.status !== 'processing') return;
        if (!acceptedTooLongAgo({ acceptedAt: payout.transferAcceptedAt, now })) return;
        await markStuckWithAlert({ ledger: this.ledger, payout, next: 'gateway_unavailable', now });
      });
    } catch (error) {
      logger.error(`O alerta do repasse não foi gravado (${(error as Error).name}).`);
    }
  }
}
