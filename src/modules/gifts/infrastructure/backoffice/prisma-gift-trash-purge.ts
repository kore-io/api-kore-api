import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import {
  TrashSources,
  type TrashPurgeSource,
} from '@/modules/guests/application/trash/trash-sources';
import { DEFAULT_TIMEZONE, TRASH_RETENTION_DAYS } from '@/modules/guests/domain/trash/trash';
import { recalculateImageUsage } from '@/modules/site/infrastructure/persistence/recalculate-image-usage';

/**
 * O expurgo dos presentes na lixeira (Lista de presentes RN07; Lixeira RN10),
 * pela conexão do backoffice: a mesma regra de data da Lixeira, fora dos
 * casamentos bloqueados. Os informados ficam, com o título (a FK anula o
 * presente deles), e o "em uso" das fotos é recalculado. Um casamento por
 * transação, com ele travado.
 */
@Injectable()
export class PrismaGiftTrashPurge implements TrashPurgeSource, OnModuleInit {
  readonly type = 'gift';

  constructor(
    private readonly sources: TrashSources,
    private readonly prisma: BackofficePrismaService,
  ) {}

  onModuleInit(): void {
    this.sources.registerPurge({ source: this });
  }

  async purgeDue({ now }: { now: Date }): Promise<number> {
    const due = (weddingId: Prisma.Sql) => Prisma.sql`
      SELECT g.id::text AS id, g.wedding_id::text AS "weddingId"
      FROM gifts g JOIN weddings w ON w.id = g.wedding_id
      WHERE g.deleted_at IS NOT NULL AND w.status <> 'purged'
        -- Casamento bloqueado RN06: a lixeira para.
        AND w.blocked_at IS NULL ${weddingId}
        AND (g.deleted_at AT TIME ZONE coalesce(w.timezone, ${DEFAULT_TIMEZONE}))::date
            + ${TRASH_RETENTION_DAYS}::int
          < (${now}::timestamptz AT TIME ZONE coalesce(w.timezone, ${DEFAULT_TIMEZONE}))::date`;
    const candidates = await this.prisma.$queryRaw<{ weddingId: string }[]>(due(Prisma.empty));
    let purged = 0;
    for (const weddingId of new Set(candidates.map((row) => row.weddingId)))
      purged += await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM weddings WHERE id = ${weddingId}::uuid FOR UPDATE`;
        // Relido sob o lock: um restaurar ou um bloqueio no meio ganha.
        const ofWedding = Prisma.sql`AND g.wedding_id = ${weddingId}::uuid`;
        const gifts = await tx.$queryRaw<{ id: string }[]>(due(ofWedding));
        if (gifts.length === 0) return 0;
        const { count } = await tx.gift.deleteMany({
          where: { weddingId, id: { in: gifts.map((gift) => gift.id) } },
        });
        await recalculateImageUsage({ client: tx, weddingId, now });
        return count;
      });
    return purged;
  }
}
