import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { RecalculateSiteImageUsage } from '@/modules/site/application/images/recalculate-site-image-usage.service';
import {
  SITE_IMAGE_STORE,
  type SiteImageStore,
} from '@/modules/site/application/ports/site-image-store.port';
import { GIFT_STORE, type GiftStore } from '@/modules/gifts/application/ports/gift-store.port';
import { SavedGifts } from '@/modules/gifts/application/gift-list/save-gift.service';
import type { GiftView } from '@/modules/gifts/application/gift-list/gift-views.service';
import type { NewGift } from '@/modules/gifts/application/gift-list/create-gift.use-case';
import { giftValues } from '@/modules/gifts/domain/gift';
import { GiftFieldsInvalidError } from '@/modules/gifts/domain/gifts.errors';

/**
 * Editar presente (RN01 e RN02): só o que vem muda. Trocar Item por Cota (e o
 * contrário) pede os campos do tipo novo e anula os do antigo; os presentes
 * informados guardam o próprio valor e o título.
 */
@Injectable()
export class UpdateGift {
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
    giftId,
    changes,
    now,
  }: {
    userId: string;
    weddingId: string;
    giftId: string;
    changes: Partial<NewGift>;
    now: Date;
  }): Promise<GiftView> {
    await this.authorization.require({ userId, weddingId, action: 'manage_gifts' });
    await this.images.lockWedding({ weddingId });
    const current = await this.gifts.row({ weddingId, giftId });

    const kind = changes.kind ?? current.kind;
    const kept = kind === current.kind ? current : null;
    const checked = giftValues({
      kind,
      amountCents:
        changes.amountCents !== undefined ? changes.amountCents : (kept?.amountCents ?? null),
      suggestedAmountsCents:
        changes.suggestedAmountsCents !== undefined
          ? changes.suggestedAmountsCents
          : (kept?.suggestedAmountsCents ?? null),
    });
    if (!checked.ok) throw new GiftFieldsInvalidError(checked.issues);
    const imageId = changes.imageId !== undefined ? changes.imageId : current.imageId;
    if (imageId && imageId !== current.imageId)
      await this.gifts.requireImage({ weddingId, imageId });

    await this.store.update({
      weddingId,
      giftId,
      data: {
        ...checked.values,
        title: changes.title ?? current.title,
        description: changes.description !== undefined ? changes.description : current.description,
        imageId,
      },
      now,
    });
    await this.imageUsage.execute({ weddingId, now });
    return this.gifts.view({ weddingId, giftId });
  }
}
