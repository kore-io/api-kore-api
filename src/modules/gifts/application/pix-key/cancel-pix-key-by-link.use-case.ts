import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { IpFailureLimit } from '@/shared/rate-limit/ip-failure-limit';
import {
  PIX_CANCEL_FAILURES_PER_MINUTE,
  PIX_CANCEL_THROTTLER,
} from '@/shared/rate-limit/rate-limits';
import { OpaqueSessionTokens } from '@/modules/access/infrastructure/providers/opaque-session-tokens';
import { IpHasher } from '@/modules/logs/infrastructure/providers/ip-hasher';
import {
  PIX_KEY_LINK_CANCELLATION,
  type PixKeyLinkCancellation,
} from '@/modules/gifts/application/ports/pix-key-link-cancellation.port';
import {
  PIX_KEY_NOTICE_SIGNAL,
  type PixKeyNoticeSignal,
} from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { PixKeyNoticeSealer } from '@/modules/gifts/application/pix-key/pix-key-notice-sealer.service';
import {
  PixKeyCancelRateLimitedError,
  WeddingPixKeyNotFoundError,
} from '@/modules/gifts/domain/gifts.errors';
import { PIX_KEY_SCREEN_PATH } from '@/modules/gifts/domain/pix-key-links';

/**
 * O cancelar pelo e-mail, sem login (RN10): o token cancela o pedido uma vez, e
 * as duas pessoas donas recebem o aviso. A resposta não leva nada do casamento.
 * O limite por IP conta só os links que não valem.
 */
@Injectable()
export class CancelPixKeyByLink {
  private readonly tokens = new OpaqueSessionTokens();
  private readonly appUrl: string;

  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(PIX_KEY_LINK_CANCELLATION) private readonly store: PixKeyLinkCancellation,
    @Inject(PIX_KEY_NOTICE_SIGNAL) private readonly signal: PixKeyNoticeSignal,
    private readonly sealer: PixKeyNoticeSealer,
    private readonly failures: IpFailureLimit,
    private readonly ipHasher: IpHasher,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' }).replace(/\/+$/, '');
  }

  async execute({ token, ip, now }: { token: string; ip: string; now: Date }): Promise<void> {
    const limit = { throttler: PIX_CANCEL_THROTTLER, ip };
    if (await this.failures.isBlocked({ ...limit, limit: PIX_CANCEL_FAILURES_PER_MINUTE }))
      throw new PixKeyCancelRateLimitedError();

    const canceled = await this.transaction.run(async () => {
      const result = await this.store.cancel({
        tokenHash: this.tokens.hash({ token }),
        ipHash: this.ipHasher.hash({ ip }),
        now,
        alertId: uuidV7({ now: now.getTime() }),
      });
      if (!result) return null;
      const { weddingId, kind, timezone, owners } = result;
      for (const owner of owners)
        await this.store.addNotice({
          notice: await this.sealer.seal({
            weddingId,
            recipientUserId: owner.userId,
            notice: {
              email: kind === 'first' ? 'registration_canceled' : 'change_canceled',
              to: owner.email,
              firstName: owner.firstName,
              weddingTimezone: timezone,
              screenUrl: `${this.appUrl}${PIX_KEY_SCREEN_PATH}`,
            },
            now,
          }),
        });
      this.transaction.schedule(() => this.signal.send({ weddingId }));
      return result;
    });
    // Fora da transação: a ativação vencida que a função gravou fica.
    if (!canceled) {
      await this.failures.recordFailure(limit);
      throw new WeddingPixKeyNotFoundError();
    }
  }
}
