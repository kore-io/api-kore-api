import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { GIFT_STORE, type GiftStore } from '@/modules/gifts/application/ports/gift-store.port';
import { GiftViews, type GiftView } from '@/modules/gifts/application/gift-list/gift-views.service';
import { GIFTS_PER_WEDDING_MAX } from '@/modules/gifts/domain/gift';

export interface GiftList {
  data: GiftView[];
  /** Fora da lixeira, com os encerrados (RN03). */
  count: number;
  limit: number;
}

/** A lista de presentes, para qualquer vínculo; lê também no bloqueio (RN04 e RN09). */
@Injectable()
export class ListGifts {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(GIFT_STORE) private readonly store: GiftStore,
    private readonly views: GiftViews,
  ) {}

  async execute({ userId, weddingId }: { userId: string; weddingId: string }): Promise<GiftList> {
    await this.authorization.require({ userId, weddingId, action: 'view' });
    const rows = await this.store.list({ weddingId });
    return {
      data: await this.views.of({ weddingId, rows }),
      count: rows.length,
      limit: GIFTS_PER_WEDDING_MAX,
    };
  }
}
