import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { AFTER_COMMIT, type AfterCommit } from '@/shared/database/after-commit.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { OpaqueSessionTokens } from '@/modules/access/infrastructure/providers/opaque-session-tokens';
import {
  PIX_KEY_MAILER,
  type PixKeyMailer,
  type PixKeyNotice,
} from '@/modules/gifts/application/ports/pix-key-mailer.port';
import {
  PIX_KEY_STORE,
  type PixKeyOwner,
  type PixKeyStore,
} from '@/modules/gifts/application/ports/pix-key-store.port';
import { pixKeyCancelUrl, PIX_KEY_SCREEN_PATH } from '@/modules/gifts/domain/pix-key-links';

/**
 * Quem recebe os e-mails da chave e os links deles (Chave Pix do casal RN10 e
 * RN14): só as pessoas donas, e cada e-mail com Cancelar leva o seu token,
 * gravado só em hash na transação; o envio é depois do commit.
 */
@Injectable()
export class PixKeyNotices {
  private readonly tokens = new OpaqueSessionTokens();
  readonly appUrl: string;

  constructor(
    @Inject(PIX_KEY_STORE) private readonly store: PixKeyStore,
    @Inject(PIX_KEY_MAILER) private readonly mailer: PixKeyMailer,
    @Inject(AFTER_COMMIT) private readonly afterCommit: AfterCommit,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' }).replace(/\/+$/, '');
  }

  get screenUrl(): string {
    return `${this.appUrl}${PIX_KEY_SCREEN_PATH}`;
  }

  /** Um link de cancelar novo, da pessoa que vai receber o e-mail. */
  async cancelUrl({
    weddingId,
    pixKeyId,
    userId,
    firstKey,
    now,
  }: {
    weddingId: string;
    pixKeyId: string;
    userId: string;
    firstKey: boolean;
    now: Date;
  }): Promise<string> {
    const { token, tokenHash } = this.tokens.generate();
    await this.store.addCancelToken({
      id: uuidV7({ now: now.getTime() }),
      weddingId,
      pixKeyId,
      userId,
      tokenHash,
      now,
    });
    return pixKeyCancelUrl({ appUrl: this.appUrl, token, firstKey });
  }

  /** As pessoas donas, quem pediu e as outras. */
  async recipients({ weddingId, requesterId }: { weddingId: string; requesterId: string }) {
    const owners = await this.store.owners({ weddingId });
    const requester = owners.find((owner) => owner.userId === requesterId)!;
    return {
      owners,
      requester,
      others: owners.filter((owner) => owner.userId !== requesterId),
      timezone: await this.store.weddingTimezone({ weddingId }),
    };
  }

  /** Depois do commit, um e-mail por pessoa. */
  send({
    owner,
    timezone,
    notice,
  }: {
    owner: PixKeyOwner;
    timezone: string;
    notice: DistributiveOmit<PixKeyNotice, 'to' | 'firstName' | 'weddingTimezone'>;
  }): void {
    this.afterCommit.schedule(() =>
      this.mailer.send({
        notice: {
          ...notice,
          to: owner.email,
          firstName: owner.firstName,
          weddingTimezone: timezone,
        },
      }),
    );
  }
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
