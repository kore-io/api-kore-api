import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  SITE_IMAGE_STORE,
  type SiteImageStore,
} from '@/modules/site/application/ports/site-image-store.port';
import { GIFT_STORE, type GiftStore } from '@/modules/gifts/application/ports/gift-store.port';
import { SavedGifts } from '@/modules/gifts/application/gift-list/save-gift.service';
import type { GiftView } from '@/modules/gifts/application/gift-list/gift-views.service';

/**
 * Encerrar e reabrir (RN06): o encerrado sai do site e guarda os informados; o
 * reaberto volta à posição que tinha. Repetir não muda nada.
 */
@Injectable()
export class SetGiftClosed {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(GIFT_STORE) private readonly store: GiftStore,
    @Inject(SITE_IMAGE_STORE) private readonly images: SiteImageStore,
    private readonly gifts: SavedGifts,
  ) {}

  async execute({
    userId,
    weddingId,
    giftId,
    closed,
    now,
  }: {
    userId: string;
    weddingId: string;
    giftId: string;
    closed: boolean;
    now: Date;
  }): Promise<GiftView> {
    await this.authorization.require({ userId, weddingId, action: 'manage_gifts' });
    await this.images.lockWedding({ weddingId });
    const current = await this.gifts.row({ weddingId, giftId });
    if ((current.closedAt !== null) !== closed)
      await this.store.setClosed({ weddingId, giftId, closedAt: closed ? now : null, now });
    return this.gifts.view({ weddingId, giftId });
  }
}
