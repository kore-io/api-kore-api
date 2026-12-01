import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  PIX_CODE_FLOOD_ALERTS,
  type PixCodeFloodAlerts,
} from '@/modules/gifts/application/ports/pix-code-volume.port';
import { PIX_CODE_FLOOD_QUEUE, type PixCodeFloodJob } from './pix-code-flood.queue';

const logger = new Logger('PixCodeFlood');

/** Abre o alerta de volume pedido pela API (Presentes no site RN08). */
@Processor(PIX_CODE_FLOOD_QUEUE)
export class PixCodeFloodProcessor extends WorkerHost {
  constructor(@Inject(PIX_CODE_FLOOD_ALERTS) private readonly alerts: PixCodeFloodAlerts) {
    super();
  }

  async process(job: Job<PixCodeFloodJob>): Promise<void> {
    await this.alerts.open({ ...job.data, now: new Date() });
    logger.warn(`Volume de códigos Pix: casamento ${job.data.weddingId}, ${job.data.day}.`);
  }

  // Sem ouvinte de 'error', o worker derruba o processo quando o Redis cai.
  @OnWorkerEvent('error')
  onError(error: Error): void {
    logger.warn(`Worker sem Redis: ${error.name}`);
  }
}
