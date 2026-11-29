import { Inject, Injectable } from '@nestjs/common';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '@/shared/storage/application/object-storage.port';
import {
  siteImageRef,
  type SiteImageRef,
} from '@/modules/site/application/editor/site-editor-view';
import { SITE_READER, type SiteReader } from '@/modules/site/application/ports/site-reader.port';
import type { GiftRow } from '@/modules/gifts/application/ports/gift-store.port';

export type GiftView = Omit<GiftRow, 'imageId'> & { image: SiteImageRef | null };

/** Os presentes com a foto pronta no lugar do id (RN02). */
@Injectable()
export class GiftViews {
  constructor(
    @Inject(SITE_READER) private readonly reader: SiteReader,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async of({
    weddingId,
    rows,
  }: {
    weddingId: string;
    rows: readonly GiftRow[];
  }): Promise<GiftView[]> {
    const ids = rows.flatMap((row) => (row.imageId ? [row.imageId] : []));
    const ready = new Map(
      (await this.reader.readyImages({ weddingId, ids })).map((image) => [image.id, image]),
    );
    return rows.map(({ imageId, ...row }) => {
      const image = imageId ? ready.get(imageId) : undefined;
      return { ...row, image: image ? siteImageRef({ image, storage: this.storage }) : null };
    });
  }
}
