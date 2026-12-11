import { Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import type {
  DroppedPixKey,
  PixKeyDropReason,
} from '@/modules/gifts/application/ports/pix-key-drop.port';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';
import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { PixKeyNoticeSealer } from '@/modules/gifts/application/pix-key/pix-key-notice-sealer.service';
import { PIX_KEY_SCREEN_PATH } from '@/modules/gifts/domain/pix-key-links';

/** O e-mail 7 (RN14), um por pessoa dona que fica, com o motivo e o resultado. */
@Injectable()
export class PixKeyDropNotices {
  private readonly screenUrl: string;

  constructor(
    private readonly sealer: PixKeyNoticeSealer,
    config: AppConfigService,
  ) {
    const appUrl = config.get({ key: 'APP_URL' }).replace(/\/+$/, '');
    this.screenUrl = `${appUrl}${PIX_KEY_SCREEN_PATH}`;
  }

  /** O pedido que o Cancelar da troca do e-mail derrubou: o aviso de cancelamento. */
  sealCanceled({
    weddingId,
    kind,
    owners,
    timezone,
    now,
  }: {
    weddingId: string;
    kind: PixKeyKind;
    owners: DroppedPixKey['owners'];
    timezone: string;
    now: Date;
  }): Promise<PixKeyNoticeRow[]> {
    const email = (
      {
        first: 'registration_canceled',
        change: 'change_canceled',
        holder: 'holder_canceled',
      } as const
    )[kind];
    return Promise.all(
      owners.map((owner) =>
        this.sealer.seal({
          weddingId,
          recipientUserId: owner.userId,
          notice: {
            email,
            to: owner.email,
            firstName: owner.firstName,
            weddingTimezone: timezone,
            screenUrl: this.screenUrl,
          },
          now,
        }),
      ),
    );
  }

  seal({
    weddingId,
    dropped,
    reason,
    now,
  }: {
    weddingId: string;
    dropped: DroppedPixKey;
    reason: PixKeyDropReason;
    now: Date;
  }): Promise<PixKeyNoticeRow[]> {
    return Promise.all(
      dropped.owners.map((owner) =>
        this.sealer.seal({
          weddingId,
          recipientUserId: owner.userId,
          notice: {
            email: 'system_canceled',
            kind: dropped.kind,
            reason,
            to: owner.email,
            firstName: owner.firstName,
            weddingTimezone: dropped.timezone,
            screenUrl: this.screenUrl,
          },
          now,
        }),
      ),
    );
  }
}
