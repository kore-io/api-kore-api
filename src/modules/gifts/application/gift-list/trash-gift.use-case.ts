import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  SITE_IMAGE_STORE,
  type SiteImageStore,
} from '@/modules/site/application/ports/site-image-store.port';
import { GIFT_STORE, type GiftStore } from '@/modules/gifts/application/ports/gift-store.port';
import { SavedGifts } from '@/modules/gifts/application/gift-list/save-gift.service';
import { GiftHasDeclarationsError } from '@/modules/gifts/domain/gifts.errors';

/**
 * Remover (RN07 e RN10): o presente vai para a lixeira por 30 dias, também com
 * informados, que guardam o título; a cerimonialista só remove o que não tem
 * informado (os ocultos contam, os desfeitos não). O log leva só ids.
 */
@Injectable()
export class TrashGift {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(GIFT_STORE) private readonly store: GiftStore,
    @Inject(SITE_IMAGE_STORE) private readonly images: SiteImageStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
    private readonly gifts: SavedGifts,
  ) {}

  async execute({
    userId,
    weddingId,
    giftId,
    ip,
    now,
  }: {
    userId: string;
    weddingId: string;
    giftId: string;
    ip: string | null;
    now: Date;
  }): Promise<void> {
    await this.authorization.require({ userId, weddingId, action: 'manage_gifts' });
    await this.images.lockWedding({ weddingId });
    const gift = await this.gifts.row({ weddingId, giftId });
    if (
      gift.hasDeclarations &&
      !(await this.authorization.can({ userId, weddingId, action: 'remove_declared_gift' }))
    )
      throw new GiftHasDeclarationsError();
    await this.store.setDeleted({ weddingId, giftId, deletedAt: now, now });
    await this.log.record({
      entry: {
        action: 'gift.deleted',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'gift',
        entityId: giftId,
        ...(ip ? { ip } : {}),
      },
    });
  }
}
