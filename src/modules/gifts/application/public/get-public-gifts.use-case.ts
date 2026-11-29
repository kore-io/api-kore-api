import { Inject, Injectable } from '@nestjs/common';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '@/shared/storage/application/object-storage.port';
import {
  PUBLIC_GIFTS_READER,
  type PublicGiftItem,
  type PublicGiftList,
  type PublicGiftsReader,
} from '@/modules/site/application/ports/public-gifts-reader.port';
import { PreviewSessions } from '@/modules/site/application/preview/preview-sessions.service';
import { PublicSiteVisit } from '@/modules/site/application/public-site/public-site-visit.service';
import { giftSectionState, type GiftSectionState } from '@/modules/site/domain/gift-section';
import { GiftSectionUnavailableError } from '@/modules/gifts/domain/gifts.errors';

export type PublicGiftView = Omit<PublicGiftItem, 'image'> & {
  image: { url: string; thumbUrl: string; width: number; height: number } | null;
};

export interface PublicGifts {
  state: GiftSectionState;
  items: PublicGiftView[];
  staleCookie: string | null;
}

/**
 * GET /v1/sites/{slug}/gifts (Presentes no site RN01 a RN04, RN09 e RN11): a
 * lista, para o grupo e para o visitante, com o site no ar; na prévia, também
 * no rascunho. Seção desligada, ou com chave e sem presente: SECTION_UNAVAILABLE.
 * Nada é gravado, e nada da chave sai aqui.
 */
@Injectable()
export class GetPublicGifts {
  constructor(
    private readonly previews: PreviewSessions,
    private readonly visit: PublicSiteVisit,
    @Inject(PUBLIC_GIFTS_READER) private readonly gifts: PublicGiftsReader,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async execute({
    slug,
    cookies,
    ip,
    now,
  }: {
    slug: string;
    cookies: Record<string, string | undefined>;
    ip: string;
    now: Date;
  }): Promise<PublicGifts> {
    const preview = await this.previews.within({
      slug,
      cookies,
      now,
      work: async ({ weddingId }) => ({
        list: await this.gifts.forPreview({ weddingId, now }),
      }),
    });
    if (preview) return this.served({ list: preview.value.list, staleCookie: null });

    const { site, staleCookie } = await this.visit.execute({ slug, cookies, ip });
    return this.served({
      list: await this.gifts.forSite({ weddingId: site.weddingId, now }),
      staleCookie,
    });
  }

  private served({
    list,
    staleCookie,
  }: {
    list: PublicGiftList | null;
    staleCookie: string | null;
  }): PublicGifts {
    const state = list && giftSectionState(list);
    if (!list || !state) throw new GiftSectionUnavailableError();
    return {
      state,
      items: list.items.map(({ image, ...item }) => ({
        ...item,
        image: image && {
          url: this.storage.publicUrl({ key: image.storageKey }),
          thumbUrl: this.storage.publicUrl({ key: image.thumbKey }),
          width: image.width,
          height: image.height,
        },
      })),
      staleCookie,
    };
  }
}
