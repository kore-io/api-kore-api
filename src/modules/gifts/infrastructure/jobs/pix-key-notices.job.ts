import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { EmailDeliveryFailures } from '@/shared/email/application/email-delivery-failures';
import type { EmailTag } from '@/shared/email/application/email-outbox.port';
import { upsertDailyScheduler } from '@/shared/jobs/daily-scheduler';
import {
  DispatchPixKeyNotices,
  PIX_KEY_NOTICE_EMAIL_TAG,
} from '@/modules/gifts/application/pix-key/dispatch-pix-key-notices.use-case';
import {
  PIX_KEY_NOTICE_OUTBOX,
  type PixKeyNoticeOutbox,
} from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { PIX_KEY_NOTICES_QUEUE, PIX_KEY_NOTICES_SCHEDULER_ID } from './pix-key-notices.queue';

// A cada minuto: as novas tentativas e o alerta dos parados há 15 minutos.
const EVERY_MINUTE = '* * * * *';
const logger = new Logger('PixKeyNotices');

@Processor(PIX_KEY_NOTICES_QUEUE)
export class PixKeyNoticesProcessor extends WorkerHost {
  constructor(private readonly dispatch: DispatchPixKeyNotices) {
    super();
  }

  async process(job: Job<{ weddingId?: string }>): Promise<{ queued: number; alerted: number }> {
    const result = await this.dispatch.execute({
      now: new Date(),
      weddingId: job.data?.weddingId,
    });
    if (result.alerted > 0) logger.warn(`Avisos da chave parados: ${result.alerted} casamento(s).`);
    return result;
  }

  // Sem ouvinte de 'error', o worker derruba o processo quando o Redis cai.
  @OnWorkerEvent('error')
  onError(error: Error): void {
    logger.warn(`Worker sem Redis: ${error.name}`);
  }
}

@Injectable()
export class PixKeyNoticesScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PIX_KEY_NOTICES_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await upsertDailyScheduler({
      queue: this.queue,
      schedulerId: PIX_KEY_NOTICES_SCHEDULER_ID,
      cronPattern: EVERY_MINUTE,
      logger,
    });
  }
}

/** O que a fila de e-mail conta sobre o aviso: saiu, ou ela desistiu e ele volta a esperar. */
@Injectable()
export class PixKeyNoticeDeliveryHandler implements OnModuleInit {
  readonly kind = PIX_KEY_NOTICE_EMAIL_TAG;

  constructor(
    private readonly failures: EmailDeliveryFailures,
    @Inject(PIX_KEY_NOTICE_OUTBOX) private readonly notices: PixKeyNoticeOutbox,
  ) {}

  onModuleInit(): void {
    this.failures.register({ handler: this });
  }

  async onDelivered({ tag }: { tag: EmailTag }): Promise<void> {
    await this.notices.markSent({ id: tag.data.noticeId, now: new Date() });
  }

  async onGaveUp({ tag }: { tag: EmailTag }): Promise<void> {
    await this.notices.release({ id: tag.data.noticeId });
  }
}
