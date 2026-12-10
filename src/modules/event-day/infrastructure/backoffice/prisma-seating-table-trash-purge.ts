import { Injectable, OnModuleInit } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import {
  TrashSources,
  type TrashPurgeSource,
} from '@/modules/guests/application/trash/trash-sources';
import { DEFAULT_TIMEZONE, TRASH_RETENTION_DAYS } from '@/modules/guests/domain/trash/trash';

/**
 * A mesa removida sai de vez no prazo da exclusão lógica (Mapa de mesas RN08),
 * pela conexão do backoffice, com a regra de data da Lixeira e fora dos
 * casamentos bloqueados. Não há Lixeira de mesas: ninguém estava mais nela.
 */
@Injectable()
export class PrismaSeatingTableTrashPurge implements TrashPurgeSource, OnModuleInit {
  readonly type = 'seatingTable';

  constructor(
    private readonly sources: TrashSources,
    private readonly prisma: BackofficePrismaService,
  ) {}

  onModuleInit(): void {
    this.sources.registerPurge({ source: this });
  }

  purgeDue({ now }: { now: Date }): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM seating_tables t USING weddings w
      WHERE w.id = t.wedding_id AND t.deleted_at IS NOT NULL
        AND w.status <> 'purged' AND w.blocked_at IS NULL
        AND (t.deleted_at AT TIME ZONE coalesce(w.timezone, ${DEFAULT_TIMEZONE}))::date
            + ${TRASH_RETENTION_DAYS}::int
          < (${now}::timestamptz AT TIME ZONE coalesce(w.timezone, ${DEFAULT_TIMEZONE}))::date`;
  }
}
