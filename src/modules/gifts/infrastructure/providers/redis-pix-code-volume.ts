import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { AppConfigService } from '@/shared/config/app-config.service';
import { REDIS_CLIENT } from '@/shared/redis/redis.module';
import { localDate } from '@/shared/kernel/time/local-date';
import type { PixCodeVolume } from '@/modules/gifts/application/ports/pix-code-volume.port';
import { PIX_CODES_PER_WEDDING_PER_DAY } from '@/modules/gifts/domain/pix-code';
import { PIX_CODE_FLOOD_QUEUE, type PixCodeFloodJob } from '../jobs/pix-code-flood.queue';

/** A conta de um dia vive 2 dias: o bastante para o dia acabar em qualquer fuso. */
const TTL_SECONDS = 2 * 24 * 60 * 60;

/** Sem novas tentativas, uma falha do banco perderia o alerta do dia (a trava já ficou). */
const RETRIES = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: 100,
};

const logger = new Logger('PixCodeVolume');

/**
 * A conta no Redis, por casamento e por dia no fuso dele (só o id e o número). O
 * primeiro código acima do limite no dia pede o alerta ao worker, uma vez; a
 * rota é um GET e não grava no banco. Com o Redis fora, o código sai igual.
 */
@Injectable()
export class RedisPixCodeVolume implements PixCodeVolume {
  private readonly prefix: string;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @InjectQueue(PIX_CODE_FLOOD_QUEUE) private readonly queue: Queue<PixCodeFloodJob>,
    config: AppConfigService,
  ) {
    this.prefix = `kore:${config.get({ key: 'APP_ENV' })}:pix_code`;
  }

  async count({
    weddingId,
    timezone,
    now,
  }: {
    weddingId: string;
    timezone: string | null;
    now: Date;
  }): Promise<void> {
    try {
      const day = localDate({ at: now, timezone });
      const key = `${this.prefix}:${weddingId}:${day}`;
      // Juntos e atômicos: sem prazo, a chave ficaria no Redis para sempre.
      const replies = await this.redis.multi().incr(key).expire(key, TTL_SECONDS, 'NX').exec();
      const [failure, codes] = (replies?.[0] ?? [new Error('Sem resposta do Redis.'), 0]) as [
        Error | null,
        number,
      ];
      if (failure) throw failure;
      if (codes <= PIX_CODES_PER_WEDDING_PER_DAY) return;
      const asked = `${key}:alert`;
      if ((await this.redis.set(asked, '1', 'EX', TTL_SECONDS, 'NX')) !== 'OK') return;
      try {
        await this.queue.add('open', { weddingId, day, codes }, RETRIES);
      } catch (error) {
        // O próximo código do dia pede de novo.
        await this.redis.del(asked);
        throw error;
      }
    } catch (error) {
      logger.warn(`A conta dos códigos Pix falhou (${(error as Error).name}).`);
    }
  }
}
