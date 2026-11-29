import { Inject, Injectable } from '@nestjs/common';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  PIX_KEY_STORE,
  type PixKeyStore,
} from '@/modules/gifts/application/ports/pix-key-store.port';
import { pixKeyRefusalError } from '@/modules/gifts/application/pix-key/pix-key-refusal';
import { PixKeyNotices } from '@/modules/gifts/application/pix-key/pix-key-notices.service';

/**
 * Cancelar pelo app o pedido que ainda não vale (RN10): qualquer pessoa dona,
 * com sessão recente. A troca cancelada avisa as duas pessoas, e a mudança de
 * nome ou cidade também; o cancelar cadastro não manda e-mail (decisão 380(5)).
 */
@Injectable()
export class CancelPixKey {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(PIX_KEY_STORE) private readonly store: PixKeyStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
    private readonly notices: PixKeyNotices,
  ) {}

  async execute({
    session,
    weddingId,
    id,
    ip,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId' | 'authenticatedAt'>;
    weddingId: string;
    id: string;
    ip: string | null;
    now: Date;
  }): Promise<void> {
    const userId = session.userId;
    await this.authorization.require({ userId, weddingId, action: 'manage_pix_key' });
    requireRecentSession({ session, now });
    const result = await this.store.cancel({
      weddingId,
      id,
      now,
      alertId: uuidV7({ now: now.getTime() }),
    });
    if (result.result !== 'ok') throw pixKeyRefusalError(result);
    const { kind, keyMasked } = result;

    await this.log.record({
      entry: {
        action: 'pix_key.canceled',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'pix_key',
        entityId: id,
        data: { reason: 'user', kind, keyMasked },
        ...(ip ? { ip } : {}),
      },
    });
    if (kind === 'first') return;
    const { owners, timezone } = await this.notices.recipients({ weddingId, requesterId: userId });
    for (const owner of owners)
      await this.notices.send({
        weddingId,
        now,
        owner,
        timezone,
        notice: {
          email: kind === 'change' ? 'change_canceled' : 'holder_canceled',
          screenUrl: this.notices.screenUrl,
        },
      });
  }
}
