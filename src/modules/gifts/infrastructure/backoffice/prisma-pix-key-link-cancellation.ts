import { Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import type {
  CanceledByLink,
  PixKeyLinkCancellation,
} from '@/modules/gifts/application/ports/pix-key-link-cancellation.port';
import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { pixKeyOwners } from '@/modules/gifts/infrastructure/persistence/pix-key-owners';

/** Pela conexão do backoffice: a rota é pública, e a função confere o token. */
@Injectable()
export class PrismaPixKeyLinkCancellation implements PixKeyLinkCancellation {
  constructor(private readonly transaction: BackofficeTransaction) {}

  async cancel({
    tokenHash,
    ipHash,
    now,
    alertId,
  }: {
    tokenHash: string;
    ipHash: string | null;
    now: Date;
    alertId: string;
  }): Promise<CanceledByLink | null> {
    const tx = this.transaction.client();
    const [row] = await tx.$queryRaw<{ result: 'ok' | 'invalid' }[]>`
      SELECT cancel_pix_key_by_token(${tokenHash}, ${now}::timestamptz,
                                     ${alertId}::uuid) AS result`;
    if (row.result !== 'ok') return null;
    const token = await tx.pixKeyCancelToken.findUniqueOrThrow({
      where: { tokenHash },
      select: {
        userId: true,
        weddingId: true,
        pixKey: { select: { id: true, kind: true, keyMasked: true } },
        wedding: { select: { timezone: true } },
      },
    });
    await tx.applicationLog.createMany({
      data: [
        {
          createdAt: now,
          action: 'pix_key.canceled',
          actorKind: 'user',
          actorUserId: token.userId,
          weddingId: token.weddingId,
          entityType: 'pix_key',
          entityId: token.pixKey.id,
          data: { reason: 'link', kind: token.pixKey.kind, keyMasked: token.pixKey.keyMasked },
          ipHash,
        },
      ],
    });
    return {
      weddingId: token.weddingId,
      kind: token.pixKey.kind,
      owners: await pixKeyOwners({ client: tx, weddingId: token.weddingId }),
      timezone: token.wedding.timezone ?? 'America/Sao_Paulo',
    };
  }

  async addNotice({ notice }: { notice: PixKeyNoticeRow }): Promise<void> {
    await this.transaction.client().pixKeyNotice.createMany({ data: [notice] });
  }
}
