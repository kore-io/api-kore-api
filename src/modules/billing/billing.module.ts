import { AdminPaymentActions } from './application/payments/admin-payment-actions.use-cases';
import { ExtendAsCourtesy } from './application/wedding-lifecycle/courtesy-extension.use-case';
import { AdminRefund } from './application/refunds/admin-refund.use-case';
import { PAYOUT_ADMIN_STORE } from './application/ports/payout-admin.store.port';
import {
  ListPayoutQueue,
  RejectPayout,
  ReleasePayout,
} from './application/payouts/payout-admin.use-cases';
import { PayPayout, RetryPayout } from './application/payouts/payout-transfers.use-cases';
import { PrismaPayoutAdminStore } from './infrastructure/backoffice/prisma-payout-admin.store';
import { PAYOUT_TRANSFERS_QUEUE } from './infrastructure/jobs/payout-transfers.queue';
import { producerQueue } from '@/shared/jobs/producer-queue';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { BlockWedding } from './application/wedding-lifecycle/block-wedding.use-case';
import { WEDDING_BLOCKS } from './application/ports/wedding-blocks.port';
import { PrismaWeddingBlocks } from './infrastructure/backoffice/prisma-wedding-blocks';
import { NOTIFICATIONS_QUEUE } from '@/modules/notifications/infrastructure/jobs/notifications-queue';
import { PaymentWebhookRateLimitGuard } from '@/shared/rate-limit/payment-webhook-rate-limit.guard';
import { GATEWAY_EVENT_QUEUE } from './application/ports/gateway-event.queue.port';
import { GATEWAY_EVENT_STORE } from './application/ports/gateway-event.store.port';
import { PAYMENT_GATEWAY } from './application/ports/payment-gateway.port';
import { ProcessGatewayEvent } from './application/payments/process-gateway-event.use-case';
import { ReceiveGatewayWebhook } from './application/payments/receive-gateway-webhook.use-case';
import { PrismaGatewayEventStore } from './infrastructure/backoffice/prisma-gateway-event.store';
import {
  BullmqGatewayEventQueue,
  GATEWAY_EVENTS_QUEUE,
} from './infrastructure/jobs/gateway-events.queue';
import { LocalGatewayStore } from './infrastructure/backoffice/local-gateway/local-gateway.store';
import { PAYMENT_GATEWAY_PROVIDERS } from './infrastructure/backoffice/payment-gateway.providers';
import { PaymentWebhooksController } from './presentation/controllers/payment-webhooks.controller';
import {
  BillingQuoteController,
  PricingController,
} from './presentation/controllers/pricing.controller';
import { AccessModule } from '@/modules/access/access.module';
import { QUOTE_TARGET_READER } from './application/ports/quote-target.reader.port';
import { QuoteBilling } from './application/payments/quote-billing.use-case';
import { PrismaQuoteTargetReader } from './infrastructure/persistence/prisma-quote-target.reader';
import { PrismaPublicPricingReader } from './infrastructure/persistence/prisma-public-pricing.reader';
import { PAYMENT_PROCESSING_PROVIDERS } from './infrastructure/providers/payment-processing.providers';
import { CreatePayment } from './application/payments/create-payment.use-case';
import { GetBilling } from './application/payments/get-billing.use-case';
import {
  GATEWAY_CUSTOMERS,
  PAYMENT_REQUEST_STORE,
} from './application/ports/payment-request.store.port';
import { BILLING_VIEW_READER } from './application/ports/billing-view.reader.port';
import { PrismaPaymentRequestStore } from './infrastructure/persistence/prisma-payment-request.store';
import { PrismaGatewayCustomers } from './infrastructure/backoffice/prisma-gateway-customers';
import { PrismaBillingViewReader } from './infrastructure/persistence/prisma-billing-view.reader';
import { PaymentsController } from './presentation/controllers/payments.controller';
import { REFUND_REQUEST_STORE } from './application/ports/refund-request.store.port';
import { RequestRefund } from './application/refunds/request-refund.use-case';
import { ACCOUNT_DELETION_MAILER } from './application/ports/account-deletion-mailer.port';
import { ACCOUNT_DELETION_PREVIEW_READER } from './application/ports/account-deletion-preview.reader.port';
import { ACCOUNT_DELETION_STORE } from './application/ports/account-deletion.store.port';
import { CancelAccountDeletion } from './application/account-deletion/cancel-account-deletion.use-case';
import { GetAccountDeletionPreview } from './application/account-deletion/get-account-deletion-preview.use-case';
import { RequestAccountDeletion } from './application/account-deletion/request-account-deletion.use-case';
import { RequestAccountDeletionByAdmin } from './application/account-deletion/request-account-deletion-by-admin.use-case';
import { PrismaAccountDeletionStore } from './infrastructure/backoffice/prisma-account-deletion.store';
import { OutboxAccountDeletionMailer } from './infrastructure/mail/outbox-account-deletion-mailer';
import { PrismaAccountDeletionPreviewReader } from './infrastructure/persistence/prisma-account-deletion-preview.reader';
import { WEDDING_DELETION_STORE } from './application/ports/wedding-deletion.store.port';
import {
  CancelWeddingDeletion,
  RequestWeddingDeletion,
} from './application/wedding-lifecycle/wedding-deletion.use-cases';
import { PrismaWeddingDeletionStore } from './infrastructure/backoffice/prisma-wedding-deletion.store';
import { MeDeletionController } from './presentation/controllers/me-deletion.controller';
import { WeddingDeletionController } from './presentation/controllers/wedding-deletion.controller';
import { ChangeEndDate } from './application/wedding-lifecycle/change-end-date.use-case';
import { PrismaRefundRequestStore } from './infrastructure/persistence/prisma-refund-request.store';
import { PAYMENT_REFUNDS_QUEUE } from './infrastructure/jobs/refunds.queue';
import { PixKeyDropModule } from '@/modules/gifts/pix-key-drop.module';

/**
 * Cobrança e publicação (F3), do lado da API: a porta do gateway, o webhook, o
 * preço, a cotação, o pagamento e a leitura da cobrança.
 */
@Module({
  imports: [
    AccessModule,
    PixKeyDropModule,
    BullModule.registerQueue({ name: GATEWAY_EVENTS_QUEUE }),
    // O push da cobrança: a mesma fila produtora, sem fila offline (Central RN02).
    producerQueue(NOTIFICATIONS_QUEUE),
    BullModule.registerQueue({ name: PAYMENT_REFUNDS_QUEUE }),
    BullModule.registerQueue({ name: PAYOUT_TRANSFERS_QUEUE }),
  ],
  controllers: [
    PaymentWebhooksController,
    PricingController,
    BillingQuoteController,
    PaymentsController,
    WeddingDeletionController,
    MeDeletionController,
  ],
  providers: [
    ...PAYMENT_GATEWAY_PROVIDERS,
    { provide: GATEWAY_EVENT_STORE, useClass: PrismaGatewayEventStore },
    { provide: GATEWAY_EVENT_QUEUE, useClass: BullmqGatewayEventQueue },
    ReceiveGatewayWebhook,
    ProcessGatewayEvent,
    PaymentWebhookRateLimitGuard,
    { provide: QUOTE_TARGET_READER, useClass: PrismaQuoteTargetReader },
    QuoteBilling,
    PrismaPublicPricingReader,
    ...PAYMENT_PROCESSING_PROVIDERS,
    { provide: PAYMENT_REQUEST_STORE, useClass: PrismaPaymentRequestStore },
    { provide: GATEWAY_CUSTOMERS, useClass: PrismaGatewayCustomers },
    { provide: BILLING_VIEW_READER, useClass: PrismaBillingViewReader },
    CreatePayment,
    GetBilling,
    { provide: REFUND_REQUEST_STORE, useClass: PrismaRefundRequestStore },
    RequestRefund,
    ChangeEndDate,
    { provide: WEDDING_BLOCKS, useClass: PrismaWeddingBlocks },
    BlockWedding,
    { provide: PAYOUT_ADMIN_STORE, useClass: PrismaPayoutAdminStore },
    ListPayoutQueue,
    RejectPayout,
    ReleasePayout,
    { provide: WEDDING_DELETION_STORE, useClass: PrismaWeddingDeletionStore },
    RequestWeddingDeletion,
    CancelWeddingDeletion,
    { provide: ACCOUNT_DELETION_STORE, useClass: PrismaAccountDeletionStore },
    { provide: ACCOUNT_DELETION_PREVIEW_READER, useClass: PrismaAccountDeletionPreviewReader },
    { provide: ACCOUNT_DELETION_MAILER, useClass: OutboxAccountDeletionMailer },
    RequestAccountDeletion,
    RequestAccountDeletionByAdmin,
    CancelAccountDeletion,
    GetAccountDeletionPreview,
    AdminRefund,
    AdminPaymentActions,
    ExtendAsCourtesy,
  ],
  exports: [
    RequestAccountDeletionByAdmin,
    AdminRefund,
    AdminPaymentActions,
    ExtendAsCourtesy,
    BlockWedding,
    PayPayout,
    RetryPayout,
    ListPayoutQueue,
    RejectPayout,
    ReleasePayout,
    PAYMENT_GATEWAY,
    LocalGatewayStore,
    ReceiveGatewayWebhook,
    ProcessGatewayEvent,
  ],
})
export class BillingModule {}
