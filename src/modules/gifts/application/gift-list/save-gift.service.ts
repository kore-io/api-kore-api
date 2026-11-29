import { Inject, Injectable } from '@nestjs/common';
import { SITE_READER, type SiteReader } from '@/modules/site/application/ports/site-reader.port';
import {
  GIFT_STORE,
  type GiftRow,
  type GiftStore,
} from '@/modules/gifts/application/ports/gift-store.port';
import { GiftViews, type GiftView } from '@/modules/gifts/application/gift-list/gift-views.service';
import { GiftImageNotFoundError, GiftNotFoundError } from '@/modules/gifts/domain/gifts.errors';

/** O que criar e editar têm em comum: a foto conferida e o presente de volta. */
@Injectable()
export class SavedGifts {
  constructor(
    @Inject(GIFT_STORE) private readonly store: GiftStore,
    @Inject(SITE_READER) private readonly reader: SiteReader,
    private readonly views: GiftViews,
  ) {}

  /** A foto tem de ser uma imagem pronta deste casamento (RN02). */
  async requireImage({ weddingId, imageId }: { weddingId: string; imageId: string }) {
    const [image] = await this.reader.readyImages({ weddingId, ids: [imageId] });
    if (!image) throw new GiftImageNotFoundError();
  }

  async row({ weddingId, giftId }: { weddingId: string; giftId: string }): Promise<GiftRow> {
    const row = await this.store.find({ weddingId, giftId });
    if (!row) throw new GiftNotFoundError();
    return row;
  }

  async view({ weddingId, giftId }: { weddingId: string; giftId: string }): Promise<GiftView> {
    const [view] = await this.views.of({
      weddingId,
      rows: [await this.row({ weddingId, giftId })],
    });
    return view;
  }
}
