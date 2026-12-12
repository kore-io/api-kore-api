import { Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import type {
  DroppedPixKey,
  SystemPixKeyDrop,
} from '@/modules/gifts/application/ports/pix-key-drop.port';
import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';
import { pixKeyOwners } from '@/modules/gifts/infrastructure/persistence/pix-key-owners';

@Injectable()
export class PrismaSystemPixKeyDrop implements SystemPixKeyDrop {
  constructor(private readonly transaction: BackofficeTransaction) {}

  async drop({
    weddingId,
    reason,
    now,
    alertId,
  }: Parameters<SystemPixKeyDrop['drop']>[0]): Promise<DroppedPixKey | null> {
    const tx = this.transaction.client();
    const cause = reason === 'own_email_changed' ? 'access_email_changed' : reason;
    const [row] = await tx.$queryRaw<{ id: string; kind: PixKeyKind; keyMasked: string }[]>`
      SELECT pix_key_id::text AS id, kind::text AS kind, key_masked AS "keyMasked"
      FROM drop_pix_key_pending(${weddingId}::uuid, ${cause}::pix_key_cancel_reason, NULL,
                                ${now}::timestamptz, ${alertId}::uuid)`;
    if (!row) return null;
    await tx.applicationLog.createMany({
      data: [
        {
          createdAt: now,
          action: 'pix_key.canceled',
          actorKind: 'system',
          weddingId,
          entityType: 'pix_key',
          entityId: row.id,
          data: { reason, kind: row.kind, keyMasked: row.keyMasked },
        },
      ],
    });
    return {
      pixKeyId: row.id,
      kind: row.kind,
      keyMasked: row.keyMasked,
      ...(await this.recipients({ weddingId })),
    };
  }

  async recordCanceledByEmailChange({
    weddingId,
    pixKeyId,
    kind,
    keyMasked,
    userId,
    now,
  }: Parameters<SystemPixKeyDrop['recordCanceledByEmailChange']>[0]) {
    await this.transaction.client().applicationLog.createMany({
      data: [
        {
          createdAt: now,
          action: 'pix_key.canceled',
          actorKind: 'user',
          actorUserId: userId,
          weddingId,
          entityType: 'pix_key',
          entityId: pixKeyId,
          data: { reason: 'email_change_canceled', kind, keyMasked },
        },
      ],
    });
    return this.recipients({ weddingId });
  }

  async addNotice({ notice }: { notice: PixKeyNoticeRow }): Promise<void> {
    await this.transaction.client().pixKeyNotice.createMany({ data: [notice] });
  }

  private async recipients({ weddingId }: { weddingId: string }) {
    const tx = this.transaction.client();
    const wedding = await tx.wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: { timezone: true },
    });
    return {
      owners: await pixKeyOwners({ client: tx, weddingId }),
      timezone: wedding.timezone ?? 'America/Sao_Paulo',
    };
  }
}
