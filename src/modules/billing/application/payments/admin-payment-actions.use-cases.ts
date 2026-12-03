import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
  type PresignedPut,
} from '@/shared/storage/application/object-storage.port';
import { withDeadline } from '@/shared/kernel/time/with-deadline';
import {
  PaymentNotFoundError,
  PaymentNotMismatchedError,
  RefundNotFailedError,
  RefundNotRequestedError,
  RefundReceiptMissingError,
  RefundReceiptNotFoundError,
} from '@/modules/billing/domain/billing.errors';
import {
  isRefundReceiptKeyOf,
  REFUND_RECEIPT_MAX_BYTES,
  REFUND_RECEIPT_UPLOAD_SECONDS,
  refundReceiptContentType,
  refundReceiptKey,
  type RefundReceiptContentType,
} from '@/modules/billing/domain/refunds/refund-receipt';
import {
  ADMIN_BILLING_STORE,
  type AdminBillingStore,
} from '@/modules/billing/application/ports/admin-billing.store.port';
import {
  PAYMENT_LEDGER,
  type PaymentLedger,
} from '@/modules/billing/application/ports/payment-ledger.port';
import {
  PAYMENT_GATEWAY,
  type GatewayCharge,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import {
  REFUND_QUEUE,
  type RefundQueue,
} from '@/modules/billing/application/ports/refund-queue.port';
import { SyncPaymentWithGateway } from './sync-payment.use-case';

const logger = new Logger('AdminPaymentActions');

/** Quanto o Tentar de novo espera a consulta antes de seguir pela fila (decisão 420(5)). */
export const RETRY_CONSULT_DEADLINE_MS = 5000;

/**
 * As ações dos alertas de dinheiro (Backoffice - cobrança RN11; B10-3, B2-7 e
 * B3-1), só do Admin, com motivo e log.
 */
@Injectable()
export class AdminPaymentActions {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(PAYMENT_LEDGER) private readonly ledger: PaymentLedger,
    @Inject(REFUND_QUEUE) private readonly refunds: RefundQueue,
    @Inject(ADMIN_BILLING_STORE) private readonly store: AdminBillingStore,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly sync: SyncPaymentWithGateway,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  /** Aplicar mesmo assim: só com o `gateway_amount_mismatch` aberto (409 PAYMENT_NOT_MISMATCHED). */
  async applyAnyway(input: {
    paymentId: string;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<void> {
    const result = await this.sync.applyByAdmin(input);
    if (result === 'no_payment') throw new PaymentNotFoundError();
    if (result === 'not_applicable') throw new PaymentNotMismatchedError();
  }

  /**
   * Tentar o estorno de novo (o `refund_failed`): só em refund_requested com a
   * falha (409 REFUND_NOT_FAILED). Antes de responder, a consulta ao gateway,
   * fora da transação e com prazo (decisão 420(5)): estorno já feito, o
   * pagamento vira refunded aqui. Senão, ou sem resposta a tempo, a marca da
   * desistência sai e o job, depois do commit, consulta a cobrança antes de
   * chamar a porta (Pagamentos e arrependimento RN05). Daqui nunca sai um
   * estorno: não há como pedir dois.
   */
  async retryRefund({
    paymentId,
    adminUserId,
    reason,
    now,
  }: {
    paymentId: string;
    adminUserId: string;
    reason: string | null;
    now: Date;
  }): Promise<'refunded' | 'refund_retried'> {
    await this.transaction.run(() => this.lockFailedRefund({ paymentId }));
    const charge = await this.consultRefunded({ paymentId });
    // O que o gateway diz entra pela mesma máquina do webhook (idempotente).
    if (charge) await this.sync.execute({ paymentId, charge, now });
    return this.transaction.run(async () => {
      const { payment, wedding } = charge
        ? await this.lockPayment({ paymentId })
        : await this.lockFailedRefund({ paymentId });
      await this.store.clearRefundFailure({
        paymentId,
        weddingId: wedding.id,
        adminUserId,
        reason,
        previousAttempts: payment.refundAttempts,
        now,
      });
      if (payment.status === 'refunded') return 'refunded';
      // Pagamentos RN05 (decisão 275): zera a contagem; recomeça na tentativa
      // 1, com o 1 h, 6 h e 24 h se ela falhar. O id é o da tentativa 1 (RN04).
      this.transaction.schedule(() => this.refunds.enqueue({ paymentId, attempt: 1, delayMs: 0 }));
      return 'refund_retried';
    });
  }

  private async lockPayment({ paymentId }: { paymentId: string }) {
    const locked = await this.ledger.lock({ paymentId });
    if (!locked) throw new PaymentNotFoundError();
    return locked;
  }

  private async lockFailedRefund({ paymentId }: { paymentId: string }) {
    const locked = await this.lockPayment({ paymentId });
    if (locked.payment.status !== 'refund_requested' || !locked.payment.refundFailedAt)
      throw new RefundNotFailedError();
    return locked;
  }

  /** A cobrança, só se o gateway a diz estornada; sem resposta, nulo. */
  private async consultRefunded({
    paymentId,
  }: {
    paymentId: string;
  }): Promise<GatewayCharge | null> {
    try {
      const charge = await withDeadline({
        work: this.gateway.getCharge({ externalReference: paymentId }),
        ms: RETRY_CONSULT_DEADLINE_MS,
      });
      return charge?.status === 'refunded' ? charge : null;
    } catch (error) {
      // Só o tipo do erro (decisão 134); o job consulta de novo.
      logger.warn(`Consulta do estorno de ${paymentId} sem resposta: ${(error as Error).name}`);
      return null;
    }
  }

  /**
   * A URL de envio do comprovante (decisão 259(1)): no padrão das Imagens,
   * presa à chave, ao tipo e ao tamanho, no bucket privado.
   */
  async authorizeReceiptUpload({
    paymentId,
    contentType,
    sizeBytes,
    now,
  }: {
    paymentId: string;
    contentType: RefundReceiptContentType;
    sizeBytes: number;
    now: Date;
  }): Promise<{ receiptKey: string; upload: PresignedPut }> {
    const state = await this.transaction.run(() => this.store.refundState({ paymentId }));
    if (!state) throw new PaymentNotFoundError();
    if (state.status !== 'refund_requested') throw new RefundNotRequestedError();
    // Decisão 262: o comprovante só depois de o estorno do gateway falhar.
    if (!state.refundFailed) throw new RefundNotFailedError();
    const receiptKey = refundReceiptKey({
      paymentId,
      token: randomBytes(16).toString('hex'),
      contentType,
    });
    const upload = await this.storage.presignPut({
      bucket: 'private',
      key: receiptKey,
      contentType,
      sizeBytes,
      now,
      expiresInSeconds: REFUND_RECEIPT_UPLOAD_SECONDS,
    });
    return { receiptKey, upload };
  }

  /**
   * Registrar reembolso feito por fora: a chave tem de ser deste pagamento e o
   * arquivo tem de ter chegado, até 10 MB (422 REFUND_RECEIPT_MISSING).
   */
  async recordManualRefund(input: {
    paymentId: string;
    adminUserId: string;
    reason: string;
    receiptKey: string;
    now: Date;
  }): Promise<void> {
    // O estado antes do arquivo (a transação do sync confere de novo, travada).
    const state = await this.transaction.run(() =>
      this.store.refundState({ paymentId: input.paymentId }),
    );
    if (!state) throw new PaymentNotFoundError();
    if (state.status !== 'refund_requested') throw new RefundNotRequestedError();
    if (!state.refundFailed) throw new RefundNotFailedError();
    if (!isRefundReceiptKeyOf({ key: input.receiptKey, paymentId: input.paymentId }))
      throw new RefundReceiptMissingError();
    const head = await this.storage.head({ bucket: 'private', key: input.receiptKey });
    if (!head || head.sizeBytes > REFUND_RECEIPT_MAX_BYTES) throw new RefundReceiptMissingError();
    const result = await this.sync.recordManualRefund({ ...input, receipt: input.receiptKey });
    if (result === 'no_payment') throw new PaymentNotFoundError();
    if (result === 'not_applicable') throw new RefundNotRequestedError();
    if (result === 'not_failed') throw new RefundNotFailedError();
  }

  /** O comprovante, só para o Admin (decisão 259(1)). */
  async readReceipt({
    paymentId,
  }: {
    paymentId: string;
  }): Promise<{ body: Buffer; contentType: RefundReceiptContentType }> {
    const key = await this.transaction.run(() => this.store.receiptKeyOf({ paymentId }));
    if (key === undefined) throw new PaymentNotFoundError();
    if (!key) throw new RefundReceiptNotFoundError();
    const head = await this.storage.head({ bucket: 'private', key });
    if (!head) throw new RefundReceiptNotFoundError();
    return {
      body: await this.storage.get({ bucket: 'private', key }),
      contentType: refundReceiptContentType(key),
    };
  }
}
