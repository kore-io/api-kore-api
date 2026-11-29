import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { PIX_KEY_ACTIVATION_STORE } from './application/ports/pix-key-activation.port';
import { ActivateWeddingPixKeys } from './application/pix-key/activate-pix-keys.use-case';
import { PrismaPixKeyActivationStore } from './infrastructure/backoffice/prisma-pix-key-activation';
import {
  WEDDING_PIX_KEY_ACTIVATION_QUEUE,
  WeddingPixKeyActivationProcessor,
  WeddingPixKeyActivationScheduler,
} from './infrastructure/jobs/pix-key-activation.job';

/** Rotinas dos presentes, do lado do worker: a ativação das trocas da chave do casal. */
@Module({
  imports: [BullModule.registerQueue({ name: WEDDING_PIX_KEY_ACTIVATION_QUEUE })],
  providers: [
    { provide: PIX_KEY_ACTIVATION_STORE, useClass: PrismaPixKeyActivationStore },
    ActivateWeddingPixKeys,
    WeddingPixKeyActivationProcessor,
    WeddingPixKeyActivationScheduler,
  ],
})
export class GiftsWorkerModule {}
