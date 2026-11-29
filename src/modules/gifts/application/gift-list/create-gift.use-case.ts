import { Inject, Injectable } from '@nestjs/common';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { RecalculateSiteImageUsage } from '@/modules/site/application/images/recalculate-site-image-usage.service';
import {
  SITE_IMAGE_STORE,
  type SiteImageStore,
} from '@/modules/site/application/ports/site-image-store.port';
import { GIFT_STORE, type GiftStore } from '@/modules/gifts/application/ports/gift-store.port';
import { SavedGifts } from '@/modules/gifts/application/gift-list/save-gift.service';
import type { GiftView } from '@/modules/gifts/application/gift-list/gift-views.service';
import { GIFTS_PER_WEDDING_MAX, giftValues, type GiftKind } from '@/modules/gifts/domain/gift';
import { GiftFieldsInvalidError, GiftLimitReachedError } from '@/modules/gifts/domain/gifts.errors';

export interface NewGift {
  kind: GiftKind;
  title: string;
  description: string | null;
  imageId: string | null;
  amountCents: number | null;
  suggestedAmountsCents: number[] | null;
}

/**
 * Adicionar presente (RN01 a RN05), no fim da lista: o casal ou a
 * cerimonialista, até 100 fora da lixeira, contados com o lock do casamento.
 */
@Injectable()
export class CreateGift {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(GIFT_STORE) private readonly store: GiftStore,
    @Inject(SITE_IMAGE_STORE) private readonly images: SiteImageStore,
    private readonly imageUsage: RecalculateSiteImageUsage,
    private readonly gifts: SavedGifts,
  ) {}

  async execute({
    userId,
    weddingId,
    gift,
    now,
  }: {
    userId: string;
    weddingId: string;
    gift: NewGift;
    now: Date;
  }): Promise<GiftView> {
    await this.authorization.require({ userId, weddingId, action: 'manage_gifts' });
    const checked = giftValues(gift);
    if (!checked.ok) throw new GiftFieldsInvalidError(checked.issues);

    await this.images.lockWedding({ weddingId });
    if ((await this.store.list({ weddingId })).length >= GIFTS_PER_WEDDING_MAX)
      throw new GiftLimitReachedError();
    if (gift.imageId) await this.gifts.requireImage({ weddingId, imageId: gift.imageId });

    const id = uuidV7({ now: now.getTime() });
    await this.store.create({
      id,
      weddingId,
      position: (await this.store.lastPosition({ weddingId })) + 1,
      data: {
        ...checked.values,
        title: gift.title,
        description: gift.description,
        imageId: gift.imageId,
      },
      now,
    });
    await this.imageUsage.execute({ weddingId, now });
    return this.gifts.view({ weddingId, giftId: id });
  }
}
