import { Inject, Injectable } from '@nestjs/common';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  TRASH_PURGE,
  type PurgeCounts,
  type TrashPurge,
} from '@/modules/guests/application/ports/trash-purge.port';
import { TrashSources } from '@/modules/guests/application/trash/trash-sources';

export const GUESTS_PURGED_ACTION = 'guests.purged';

/** As contagens da execução, com as das outras fontes. */
export type TrashPurgeResult = PurgeCounts & { gifts?: number; seatingTables?: number };

/**
 * Expurgo diário da lixeira (Lixeira RN10 e RN11; decisão 186, item 15): apaga
 * de vez o que passou do purgeAt e grava um registro por execução, com as
 * contagens e o ator system, como o expurgo do IP real.
 */
@Injectable()
export class PurgeTrash {
  constructor(
    @Inject(TRASH_PURGE) private readonly purge: TrashPurge,
    @Inject(APPLICATION_LOG_WRITER) private readonly applicationLog: ApplicationLogWriter,
    private readonly sources: TrashSources,
  ) {}

  async execute({ now }: { now: Date }): Promise<TrashPurgeResult> {
    const counts: TrashPurgeResult = await this.purge.purgeDue({ now });
    // As fontes de outros contextos (os presentes; Lista de presentes RN07).
    for (const source of this.sources.allPurges())
      counts[`${source.type}s`] = await source.purgeDue({ now });
    await this.applicationLog.record({
      entry: {
        action: GUESTS_PURGED_ACTION,
        actorKind: 'system',
        data: { ...counts, now: now.toISOString() },
      },
    });
    return counts;
  }
}
