import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  TrashSources,
  type TrashSource,
  type TrashSourceRestore,
  type TrashSourceRow,
} from '@/modules/guests/application/trash/trash-sources';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  SITE_IMAGE_STORE,
  type SiteImageStore,
} from '@/modules/site/application/ports/site-image-store.port';
import { GIFT_STORE, type GiftStore } from '@/modules/gifts/application/ports/gift-store.port';
import { GIFTS_PER_WEDDING_MAX } from '@/modules/gifts/domain/gift';

/**
 * Os presentes na Lixeira (RN07 e RN10; Lixeira RN01 e RN09): listar e
 * restaurar como estavam (o encerrado volta encerrado, na posição que tinha),
 * por quem mexe na lista, com o limite de 100 e o log só com ids.
 */
@Injectable()
export class GiftTrashSource implements TrashSource, OnModuleInit {
  readonly type = 'gift';

  constructor(
    private readonly sources: TrashSources,
    private readonly authorization: WeddingAuthorization,
    @Inject(GIFT_STORE) private readonly store: GiftStore,
    @Inject(SITE_IMAGE_STORE) private readonly images: SiteImageStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  onModuleInit(): void {
    this.sources.register({ source: this });
  }

  async list({ weddingId }: { weddingId: string }): Promise<TrashSourceRow[]> {
    const gifts = await this.store.listTrashed({ weddingId });
    return gifts.map(({ id, title, closedAt, deletedAt }) => ({
      type: 'gift',
      id,
      name: title,
      closed: closedAt !== null,
      deletedAt,
    }));
  }

  async restore({
    userId,
    weddingId,
    id,
    ip,
    now,
  }: {
    userId: string;
    weddingId: string;
    id: string;
    ip: string | null;
    now: Date;
  }): Promise<TrashSourceRestore> {
    await this.authorization.require({ userId, weddingId, action: 'manage_gifts' });
    await this.images.lockWedding({ weddingId });
    const gift = (await this.store.listTrashed({ weddingId })).find((row) => row.id === id);
    if (!gift) return { result: 'not_found' };
    if ((await this.store.countListed({ weddingId })) >= GIFTS_PER_WEDDING_MAX)
      return { result: 'limit_reached' };
    await this.store.setDeleted({ weddingId, giftId: id, deletedAt: null, now });
    await this.log.record({
      entry: {
        action: 'gift.restored',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'gift',
        entityId: id,
        ...(ip ? { ip } : {}),
      },
    });
    return { result: 'restored', name: gift.title, closed: gift.closedAt !== null };
  }
}
