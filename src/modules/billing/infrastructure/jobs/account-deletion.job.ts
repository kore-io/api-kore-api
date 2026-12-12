import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { upsertDailyScheduler } from '@/shared/jobs/daily-scheduler';
import {
  type AccountDeletionTally,
  ExecuteAccountDeletions,
} from '@/modules/billing/application/account-deletion/execute-account-deletions.use-case';

export const ACCOUNT_DELETION_QUEUE = 'account-deletion';
export const ACCOUNT_DELETION_SCHEDULER_ID = 'execute-account-deletions';
// Todo dia às 0h10, horário de Brasília: logo depois da virada, que é a hora em que o
// acesso sai (`accessEndsAt` é 00:00 de Brasília). O Cancelar vale até o job pegar o pedido.
const DAILY_AT_0_10AM = '10 0 * * *';

const logger = new Logger('AccountDeletion');

/** O fim dos 7 dias da exclusão da conta: o acesso, as travas e a lápide (Conta RN10 a RN13). */
@Processor(ACCOUNT_DELETION_QUEUE)
export class AccountDeletionProcessor extends WorkerHost {
  constructor(private readonly execute: ExecuteAccountDeletions) {
    super();
  }

  async process(): Promise<AccountDeletionTally> {
    const tally = await this.execute.execute({ now: new Date() });
    logger.log(
      `Exclusão de conta: ${tally.eve} vésperas, ${tally.accessRemoved} acessos encerrados, ` +
        `${tally.completed} lápides, ${tally.waiting} esperando trava, ${tally.failed} falhas, ${tally.deadlines} prazos.`,
    );
    return tally;
  }

  // Sem ouvinte de 'error', o worker derruba o processo quando o Redis cai.
  @OnWorkerEvent('error')
  onError(error: Error): void {
    logger.warn(`Worker sem Redis: ${error.name}`);
  }
}

@Injectable()
export class AccountDeletionScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(ACCOUNT_DELETION_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await upsertDailyScheduler({
      queue: this.queue,
      schedulerId: ACCOUNT_DELETION_SCHEDULER_ID,
      cronPattern: DAILY_AT_0_10AM,
      logger,
    });
  }
}
