import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  SITE_IMAGE_STORE,
  type SiteImageStore,
} from '@/modules/site/application/ports/site-image-store.port';
import { GIFT_STORE, type GiftStore } from '@/modules/gifts/application/ports/gift-store.port';
import {
  ListGifts,
  type GiftList,
} from '@/modules/gifts/application/gift-list/list-gifts.use-case';
import { moveNeighbor } from '@/modules/gifts/domain/gift';
import { GiftNotFoundError } from '@/modules/gifts/domain/gifts.errors';

/**
 * Subir e Descer (RN05): troca a posição com o vizinho aberto, com o lock do
 * casamento; duas pessoas movendo se somam em série. Devolve a lista nova, para
 * o anúncio "posição n de total".
 */
@Injectable()
export class MoveGift {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(GIFT_STORE) private readonly store: GiftStore,
    @Inject(SITE_IMAGE_STORE) private readonly images: SiteImageStore,
    private readonly list: ListGifts,
  ) {}

  async execute({
    userId,
    weddingId,
    giftId,
    direction,
    now,
  }: {
    userId: string;
    weddingId: string;
    giftId: string;
    direction: 'up' | 'down';
    now: Date;
  }): Promise<GiftList> {
    await this.authorization.require({ userId, weddingId, action: 'manage_gifts' });
    await this.images.lockWedding({ weddingId });
    const listed = await this.store.list({ weddingId });
    const gift = listed.find((row) => row.id === giftId);
    if (!gift) throw new GiftNotFoundError();
    const other = moveNeighbor({ listed, id: giftId, direction });
    if (other) {
      await this.store.setPosition({ weddingId, giftId, position: other.position, now });
      await this.store.setPosition({ weddingId, giftId: other.id, position: gift.position, now });
    }
    return this.list.execute({ userId, weddingId });
  }
}
