import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  DroppedPixKey,
  LeavingOwnerPixKeyDrop,
} from '@/modules/gifts/application/ports/pix-key-drop.port';
import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';
import { pixKeyOwners } from '@/modules/gifts/infrastructure/persistence/pix-key-owners';

/** Na transação da requisição (kore_app): a função confere quem está na sessão. */
@Injectable()
export class PrismaLeavingOwnerPixKeyDrop implements LeavingOwnerPixKeyDrop {
  constructor(private readonly tenant: TenantTransaction) {}

  async drop({
    weddingId,
    userId,
    now,
    alertId,
  }: Parameters<LeavingOwnerPixKeyDrop['drop']>[0]): Promise<DroppedPixKey | null> {
    const tx = this.tenant.client();
    const [row] = await tx.$queryRaw<{ id: string; kind: PixKeyKind; keyMasked: string }[]>`
      SELECT pix_key_id::text AS id, kind::text AS kind, key_masked AS "keyMasked"
      FROM drop_my_pix_key_pending(${weddingId}::uuid, ${now}::timestamptz, ${alertId}::uuid)`;
    if (!row) return null;
    // Direto na tabela, como as outras quedas: o ator é o sistema, sem IP.
    await tx.applicationLog.createMany({
      data: [
        {
          createdAt: now,
          action: 'pix_key.canceled',
          actorKind: 'system',
          weddingId,
          entityType: 'pix_key',
          entityId: row.id,
          data: { reason: 'requester_removed', kind: row.kind, keyMasked: row.keyMasked },
        },
      ],
    });
    const wedding = await tx.wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: { timezone: true },
    });
    const owners = await pixKeyOwners({ client: tx, weddingId });
    return {
      pixKeyId: row.id,
      kind: row.kind,
      keyMasked: row.keyMasked,
      // Quem está saindo não é mais dona quando o e-mail sai.
      owners: owners.filter((owner) => owner.userId !== userId),
      timezone: wedding.timezone ?? 'America/Sao_Paulo',
    };
  }

  async addNotice({ notice }: { notice: PixKeyNoticeRow }): Promise<void> {
    // createMany não usa RETURNING: o app só grava nesta tabela.
    await this.tenant.client().pixKeyNotice.createMany({ data: [notice] });
  }
}
