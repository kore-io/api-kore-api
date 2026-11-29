import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { PixKeyNoticeSignal } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { DISPATCH_PIX_KEY_NOTICES_JOB, PIX_KEY_NOTICES_QUEUE } from './pix-key-notices.queue';

const SIGNAL_WAIT_MS = 2_000;
const logger = new Logger('PixKeyNoticeSignal');

/** Um job para o worker enviar já; o aviso está no banco, então a falha só atrasa. */
@Injectable()
export class BullmqPixKeyNoticeSignal implements PixKeyNoticeSignal {
  constructor(@InjectQueue(PIX_KEY_NOTICES_QUEUE) private readonly queue: Queue) {}

  async send({ weddingId }: { weddingId: string }): Promise<void> {
    const added = this.queue
      .add(
        DISPATCH_PIX_KEY_NOTICES_JOB,
        { weddingId },
        { removeOnComplete: true, removeOnFail: true },
      )
      .then(
        () => true,
        () => false,
      );
    const waited = new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), SIGNAL_WAIT_MS).unref();
    });
    if (!(await Promise.race([added, waited])))
      logger.warn('Fila dos avisos indisponível; a rotina envia depois.');
  }
}
