import { Inject, Injectable } from '@nestjs/common';
import { AFTER_COMMIT, type AfterCommit } from '@/shared/database/after-commit.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { OpaqueSessionTokens } from '@/modules/access/infrastructure/providers/opaque-session-tokens';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  PRODUCT_EVENT_RECORDER,
  type ProductEventRecorder,
} from '@/modules/product-events/application/ports/product-event-recorder.port';
import {
  PIX_KEY_STORE,
  type PixKeyStore,
} from '@/modules/gifts/application/ports/pix-key-store.port';
import { pixKeyRefusalError } from '@/modules/gifts/application/pix-key/pix-key-refusal';
import { PixKeyNotices } from '@/modules/gifts/application/pix-key/pix-key-notices.service';
import { WeddingPixKeyLinkExpiredError } from '@/modules/gifts/domain/gifts.errors';

/**
 * Confirmar pelo link, na sessão de quem pediu e sem novo login (RN05 a RN08):
 * a primeira chave e o nome ou cidade valem na hora; a troca, 48 horas depois,
 * com o aviso e o Cancelar para as duas pessoas.
 */
@Injectable()
export class ConfirmPixKey {
  private readonly tokens = new OpaqueSessionTokens();

  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(PIX_KEY_STORE) private readonly store: PixKeyStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
    @Inject(PRODUCT_EVENT_RECORDER) private readonly productEvents: ProductEventRecorder,
    @Inject(AFTER_COMMIT) private readonly afterCommit: AfterCommit,
    private readonly notices: PixKeyNotices,
  ) {}

  async execute({
    userId,
    weddingId,
    token,
    ip,
    now,
  }: {
    userId: string;
    weddingId: string;
    token: string;
    ip: string | null;
    now: Date;
  }): Promise<{ id: string; status: 'active' | 'pending_activation'; activeFrom: Date }> {
    await this.authorization.require({ userId, weddingId, action: 'manage_pix_key' });
    const result = await this.store.confirm({
      weddingId,
      tokenHash: this.tokens.hash({ token }),
      now,
      alertId: uuidV7({ now: now.getTime() }),
    });
    if (result.result === 'expired') throw new WeddingPixKeyLinkExpiredError();
    if (result.result !== 'ok') throw pixKeyRefusalError(result);
    const { id, kind, status, activeFrom, keyMasked, holderName, city, afterEmailChange } = result;

    await this.log.record({
      entry: {
        action: kind === 'holder' ? 'pix_key.holder_changed' : 'pix_key.changed',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'pix_key',
        entityId: id,
        data: { kind, keyMasked, activeFrom: activeFrom.toISOString() },
        ...(ip ? { ip } : {}),
      },
    });
    // A primeira chave que espera o Cancelar da troca do e-mail é contada aqui,
    // com a data em que passa a valer: a ativação roda no worker, sem os eventos.
    if (result.firstActivation || (kind === 'first' && afterEmailChange))
      this.afterCommit.schedule(() =>
        this.productEvents.record({
          event: { name: 'chave_pix_ativa', weddingId },
          occurredAt: activeFrom,
        }),
      );

    const { owners, requester, others, timezone } = await this.notices.recipients({
      weddingId,
      requesterId: userId,
    });
    if (kind === 'first')
      for (const owner of others)
        await this.notices.send({
          weddingId,
          now,
          owner,
          timezone,
          notice: {
            email: 'first_confirmed',
            requesterName: requester.displayName,
            keyMasked,
            holderName,
            screenUrl: this.notices.screenUrl,
            ...(afterEmailChange ? { activeFrom } : {}),
          },
        });
    if (kind === 'change')
      for (const owner of owners)
        await this.notices.send({
          weddingId,
          now,
          owner,
          timezone,
          notice: {
            email: 'change_confirmed',
            keyMasked,
            holderName,
            activeFrom,
            afterEmailChange,
            cancelUrl: await this.notices.cancelUrl({
              weddingId,
              pixKeyId: id,
              userId: owner.userId,
              firstKey: false,
              now,
            }),
          },
        });
    if (kind === 'holder')
      for (const owner of owners)
        await this.notices.send({
          weddingId,
          now,
          owner,
          timezone,
          notice: {
            email: 'holder_changed',
            holderName,
            city,
            screenUrl: this.notices.screenUrl,
          },
        });
    return { id, status, activeFrom };
  }
}
