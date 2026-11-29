import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { EMAIL_OUTBOX } from '@/shared/email/application/email-outbox.port';
import { EmailQueuesModule } from '@/shared/email/email-queues.module';
import { BullmqEmailOutbox } from '@/shared/email/infrastructure/bullmq-email-outbox';
import { PIX_KEY_ACTIVATION_STORE } from './application/ports/pix-key-activation.port';
import { ActivateWeddingPixKeys } from './application/pix-key/activate-pix-keys.use-case';
import { DispatchPixKeyNotices } from './application/pix-key/dispatch-pix-key-notices.use-case';
import { PIX_KEY_NOTICE_OUTBOX } from './application/ports/pix-key-notice-outbox.port';
import { PrismaPixKeyNoticeOutbox } from './infrastructure/backoffice/prisma-pix-key-notice-outbox';
import {
  PixKeyNoticeDeliveryHandler,
  PixKeyNoticesProcessor,
  PixKeyNoticesScheduler,
} from './infrastructure/jobs/pix-key-notices.job';
import { PIX_KEY_NOTICES_QUEUE } from './infrastructure/jobs/pix-key-notices.queue';
import { PrismaPixKeyActivationStore } from './infrastructure/backoffice/prisma-pix-key-activation';
import {
  WEDDING_PIX_KEY_ACTIVATION_QUEUE,
  WeddingPixKeyActivationProcessor,
  WeddingPixKeyActivationScheduler,
} from './infrastructure/jobs/pix-key-activation.job';
import { TrashSourcesModule } from '@/modules/guests/trash-sources.module';
import { PrismaGiftTrashPurge } from './infrastructure/backoffice/prisma-gift-trash-purge';
import { PIX_CODE_FLOOD_ALERTS } from './application/ports/pix-code-volume.port';
import { PrismaPixCodeFloodAlerts } from './infrastructure/backoffice/prisma-pix-code-flood-alerts';
import { PixCodeFloodProcessor } from './infrastructure/jobs/pix-code-flood.job';
import { PIX_CODE_FLOOD_QUEUE } from './infrastructure/jobs/pix-code-flood.queue';

/** Rotinas dos presentes, do lado do worker: a ativação e os avisos da chave do casal. */
@Module({
  imports: [
    BullModule.registerQueue({ name: WEDDING_PIX_KEY_ACTIVATION_QUEUE }),
    BullModule.registerQueue({ name: PIX_KEY_NOTICES_QUEUE }),
    BullModule.registerQueue({ name: PIX_CODE_FLOOD_QUEUE }),
    EmailQueuesModule,
    TrashSourcesModule,
  ],
  providers: [
    { provide: PIX_KEY_ACTIVATION_STORE, useClass: PrismaPixKeyActivationStore },
    ActivateWeddingPixKeys,
    WeddingPixKeyActivationProcessor,
    WeddingPixKeyActivationScheduler,
    { provide: PIX_KEY_NOTICE_OUTBOX, useClass: PrismaPixKeyNoticeOutbox },
    { provide: EMAIL_OUTBOX, useClass: BullmqEmailOutbox },
    DispatchPixKeyNotices,
    PixKeyNoticesProcessor,
    PixKeyNoticesScheduler,
    PixKeyNoticeDeliveryHandler,
    // O expurgo da Lixeira apaga os presentes (Lista de presentes RN07).
    PrismaGiftTrashPurge,
    { provide: PIX_CODE_FLOOD_ALERTS, useClass: PrismaPixCodeFloodAlerts },
    PixCodeFloodProcessor,
  ],
})
export class GiftsWorkerModule {}
