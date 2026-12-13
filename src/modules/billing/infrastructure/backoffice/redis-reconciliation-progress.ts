import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { z } from 'zod';
import type {
  ReconciliationProgress,
  ReconciliationProgressState,
} from '@/modules/billing/application/ports/reconciliation-progress.port';
import { AppConfigService } from '@/shared/config/app-config.service';
import { REDIS_CLIENT } from '@/shared/redis/redis.module';

const stateSchema = z.object({
  completedDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  afterId: z.uuid().nullable(),
});

/** Uma chave no Redis, que a fila da própria rodada já exige. */
@Injectable()
export class RedisReconciliationProgress implements ReconciliationProgress {
  private readonly logger = new Logger('ReconciliationProgress');
  private readonly key: string;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: AppConfigService,
  ) {
    this.key = `kore:${config.get({ key: 'APP_ENV' })}:payment_reconciliation`;
  }

  async load(): Promise<ReconciliationProgressState | null> {
    try {
      const value = await this.redis.get(this.key);
      return value ? stateSchema.parse(JSON.parse(value)) : null;
    } catch (error) {
      this.logger.warn(`Sem o ponto da rodada anterior (${(error as Error).name}).`);
      return null;
    }
  }

  async save(state: ReconciliationProgressState): Promise<void> {
    try {
      await this.redis.set(this.key, JSON.stringify(state));
    } catch (error) {
      this.logger.warn(`O ponto da rodada não foi gravado (${(error as Error).name}).`);
    }
  }
}
