import { Inject, Injectable } from '@nestjs/common';
import { imagesInUse } from '@/modules/site/domain/site-sections';
import { SITE_READER, type SiteReader } from '@/modules/site/application/ports/site-reader.port';
import { SITE_STORE, type SiteStore } from '@/modules/site/application/ports/site-store.port';

/**
 * O leitor único de "em uso" (Imagens do site RN08; Lista de presentes RN02;
 * decisão 375, T8): quem grava a capa, uma seção ou um presente recalcula por
 * aqui, para uma escrita não soltar a foto que a outra usa. Chamado depois da
 * escrita, na mesma transação, com o lock das imagens do casamento já tomado.
 */
@Injectable()
export class RecalculateSiteImageUsage {
  constructor(
    @Inject(SITE_READER) private readonly reader: SiteReader,
    @Inject(SITE_STORE) private readonly store: SiteStore,
  ) {}

  async execute({ weddingId, now }: { weddingId: string; now: Date }): Promise<void> {
    const site = await this.reader.read({ weddingId });
    if (!site) throw new Error('Casamento sem leitura na transação do vínculo.');
    await this.store.markImageUsage({
      weddingId,
      inUse: imagesInUse({
        coverImageId: site.coverImageId,
        sections: site.sections,
        giftImageIds: await this.reader.giftImageIds({ weddingId }),
      }),
      now,
    });
  }
}
