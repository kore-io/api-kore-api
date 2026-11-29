import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type { PixKeyNoticeOutbox } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';

/** Quantos avisos uma rodada toma. */
const BATCH = 100;

@Injectable()
export class PrismaPixKeyNoticeOutbox implements PixKeyNoticeOutbox {
  constructor(private readonly prisma: BackofficePrismaService) {}

  claim({ now, staleBefore, weddingId }: Parameters<PixKeyNoticeOutbox['claim']>[0]) {
    const ofWedding = weddingId ? Prisma.sql`AND wedding_id = ${weddingId}::uuid` : Prisma.empty;
    // SKIP LOCKED: duas rodadas ao mesmo tempo não tomam o mesmo aviso.
    return this.prisma.$queryRaw<{ id: string; weddingId: string; messageEncrypted: string }[]>`
      UPDATE pix_key_notices SET queued_at = ${now}::timestamptz, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM pix_key_notices
        WHERE sent_at IS NULL
          AND (queued_at IS NULL OR queued_at <= ${staleBefore}::timestamptz) ${ofWedding}
        ORDER BY created_at, id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
      RETURNING id::text AS id, wedding_id::text AS "weddingId",
                message_encrypted AS "messageEncrypted"`;
  }

  async release({ id }: { id: string }): Promise<void> {
    await this.prisma.pixKeyNotice.updateMany({
      where: { id, sentAt: null },
      data: { queuedAt: null },
    });
  }

  async markSent({ id, now }: { id: string; now: Date }): Promise<void> {
    await this.prisma.pixKeyNotice.updateMany({
      where: { id, sentAt: null },
      data: { sentAt: now, messageEncrypted: null },
    });
  }

  alertStuck({
    now,
    createdBefore,
    weddingId,
  }: Parameters<PixKeyNoticeOutbox['alertStuck']>[0]): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const stuck = await tx.pixKeyNotice.findMany({
        where: { sentAt: null, alertedAt: null, createdAt: { lte: createdBefore }, weddingId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, weddingId: true, createdAt: true },
      });
      const weddings = new Map<string, Date[]>();
      for (const notice of stuck)
        weddings.set(notice.weddingId, [
          ...(weddings.get(notice.weddingId) ?? []),
          notice.createdAt,
        ]);
      for (const [wedding, since] of weddings)
        // Um alerta aberto por casamento (o índice único); sem o destinatário nem o texto.
        await tx.alert.createMany({
          data: [
            {
              id: uuidV7({ now: now.getTime() }),
              createdAt: now,
              type: 'pix_key_notice_stuck',
              weddingId: wedding,
              entityType: 'wedding',
              entityId: wedding,
              data: { pending: since.length, since: since[0].toISOString() },
            },
          ],
          skipDuplicates: true,
        });
      await tx.pixKeyNotice.updateMany({
        where: { id: { in: stuck.map((notice) => notice.id) } },
        data: { alertedAt: now },
      });
      return weddings.size;
    });
  }
}
