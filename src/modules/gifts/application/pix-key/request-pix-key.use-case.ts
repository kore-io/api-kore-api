import { Inject, Injectable } from '@nestjs/common';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { PIX_KEY_HASHER, type PixKeyHasher } from '@/shared/crypto/application/pix-key-hasher.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { maskEmail } from '@/shared/kernel/text/mask-email';
import { maskPixKey, normalizePixKey, type PixKeyType } from '@/shared/kernel/pix/pix-key';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
import { OpaqueSessionTokens } from '@/modules/access/infrastructure/providers/opaque-session-tokens';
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
import {
  WeddingPixKeyPendingError,
  WeddingPixKeyRateLimitedError,
} from '@/modules/gifts/domain/gifts.errors';
import { pixKeyConfirmUrl, PIX_KEY_LINK_MS } from '@/modules/gifts/domain/pix-key-links';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';

export interface RequestedPixKey {
  id: string;
  kind: PixKeyKind;
  emailMasked: string;
  confirmExpiresAt: Date;
}

/**
 * Pedir a primeira chave, a troca ou a mudança de nome ou cidade (RN06 a RN08):
 * só o casal, com sessão recente. A função do banco decide o tipo do pedido sob
 * o lock do casamento e aplica a trava e o limite; aqui saem o link de 30 minutos
 * para quem pediu e os avisos.
 */
@Injectable()
export class RequestPixKey {
  private readonly tokens = new OpaqueSessionTokens();

  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(PIX_KEY_STORE) private readonly store: PixKeyStore,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
    @Inject(PIX_KEY_HASHER) private readonly hasher: PixKeyHasher,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
    private readonly notices: PixKeyNotices,
  ) {}

  async execute({
    session,
    weddingId,
    key,
    holderName,
    city,
    ip,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId' | 'authenticatedAt'>;
    weddingId: string;
    /** Nulo: só o nome e a cidade (RN08). */
    key: { type: PixKeyType; value: string } | null;
    holderName: string;
    city: string;
    ip: string | null;
    now: Date;
  }): Promise<RequestedPixKey> {
    const userId = session.userId;
    await this.authorization.require({ userId, weddingId, action: 'manage_pix_key' });
    requireRecentSession({ session, now });
    const id = uuidV7({ now: now.getTime() });
    const { token, tokenHash } = this.tokens.generate();
    const confirmExpiresAt = new Date(now.getTime() + PIX_KEY_LINK_MS);
    const result = await this.store.request({
      id,
      weddingId,
      key: key && (await this.sealed({ weddingId, ...key })),
      holderName,
      city,
      tokenHash,
      expiresAt: confirmExpiresAt,
      now,
      alertId: uuidV7({ now: now.getTime() }),
    });
    if (result.result === 'change_pending')
      throw new WeddingPixKeyPendingError(result.requestedAt, result.activeFrom);
    if (result.result === 'rate_limited') throw new WeddingPixKeyRateLimitedError();
    if (result.result !== 'ok') throw pixKeyRefusalError(result);
    const { kind, keyMasked } = result;

    await this.log.record({
      entry: {
        action: kind === 'holder' ? 'pix_key.holder_change_requested' : 'pix_key.requested',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'pix_key',
        entityId: id,
        data: { kind, keyMasked },
        ...(ip ? { ip } : {}),
      },
    });

    const { requester, others, timezone } = await this.notices.recipients({
      weddingId,
      requesterId: userId,
    });
    const confirmUrl = pixKeyConfirmUrl({ appUrl: this.notices.appUrl, weddingId, token });
    const link = (ownerId: string) =>
      this.notices.cancelUrl({
        weddingId,
        pixKeyId: id,
        userId: ownerId,
        firstKey: kind === 'first',
        now,
      });
    if (kind === 'first') {
      await this.notices.send({
        weddingId,
        now,
        owner: requester,
        timezone,
        notice: { email: 'first_confirm', keyMasked, holderName, confirmUrl },
      });
      for (const owner of others)
        await this.notices.send({
          weddingId,
          now,
          owner,
          timezone,
          notice: {
            email: 'first_requested',
            requesterName: requester.displayName,
            keyMasked,
            holderName,
            cancelUrl: await link(owner.userId),
          },
        });
    } else if (kind === 'change') {
      await this.notices.send({
        weddingId,
        now,
        owner: requester,
        timezone,
        notice: {
          email: 'change_confirm',
          keyMasked,
          holderName,
          confirmUrl,
          cancelUrl: await link(requester.userId),
        },
      });
      for (const owner of others)
        await this.notices.send({
          weddingId,
          now,
          owner,
          timezone,
          notice: {
            email: 'change_requested',
            requesterName: requester.displayName,
            keyMasked,
            holderName,
            cancelUrl: await link(owner.userId),
          },
        });
    } else {
      await this.notices.send({
        weddingId,
        now,
        owner: requester,
        timezone,
        notice: { email: 'holder_confirm', holderName, city, confirmUrl },
      });
      for (const owner of others)
        await this.notices.send({
          weddingId,
          now,
          owner,
          timezone,
          notice: {
            email: 'holder_requested',
            requesterName: requester.displayName,
            holderName,
            city,
            screenUrl: this.notices.screenUrl,
          },
        });
    }
    return {
      id,
      kind,
      emailMasked: maskEmail(requester.email),
      confirmExpiresAt,
    };
  }

  /** A chave no formato do DICT, cifrada com o casamento no contexto, e o HMAC (RN16). */
  private async sealed({
    weddingId,
    type,
    value,
  }: {
    weddingId: string;
    type: PixKeyType;
    value: string;
  }) {
    // O DTO já recusou a chave fora do formato.
    const normalized = normalizePixKey({ type, value })!;
    return {
      type,
      encrypted: await this.cipher.encrypt({
        plaintext: normalized,
        context: { table: 'pix_keys', column: 'key_encrypted', weddingId },
      }),
      hash: this.hasher.digest({ type, key: normalized }),
      masked: maskPixKey({ type, value: normalized }),
    };
  }
}
