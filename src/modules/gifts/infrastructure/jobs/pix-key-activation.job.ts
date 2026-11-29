import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { upsertDailyScheduler } from '@/shared/jobs/daily-scheduler';
import { ActivateWeddingPixKeys } from '@/modules/gifts/application/pix-key/activate-pix-keys.use-case';

export const WEDDING_PIX_KEY_ACTIVATION_QUEUE = 'wedding-pix-key-activation';
export const WEDDING_PIX_KEY_ACTIVATION_SCHEDULER_ID = 'activate-wedding-pix-keys';
// A cada 15 minutos (Chave Pix do casal RN07); o site já usa a nova na hora marcada.
const EVERY_15_MINUTES = '*/15 * * * *';

const logger = new Logger('WeddingPixKeyActivation');

@Processor(WEDDING_PIX_KEY_ACTIVATION_QUEUE)
export class WeddingPixKeyActivationProcessor extends WorkerHost {
  constructor(private readonly activate: ActivateWeddingPixKeys) {
    super();
  }

  async process(): Promise<{ activated: number }> {
    const result = await this.activate.execute({ now: new Date() });
    if (result.activated > 0) logger.log(`Chaves do casal ativadas: ${result.activated}.`);
    return result;
  }

  // Sem ouvinte de 'error', o worker derruba o processo quando o Redis cai.
  @OnWorkerEvent('error')
  onError(error: Error): void {
    logger.warn(`Worker sem Redis: ${error.name}`);
  }
}

@Injectable()
export class WeddingPixKeyActivationScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(WEDDING_PIX_KEY_ACTIVATION_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await upsertDailyScheduler({
      queue: this.queue,
      schedulerId: WEDDING_PIX_KEY_ACTIVATION_SCHEDULER_ID,
      cronPattern: EVERY_15_MINUTES,
      logger,
    });
  }
}
