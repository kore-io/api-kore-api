import { Inject, Injectable } from '@nestjs/common';
import { SITE_STORE, type SiteStore } from '@/modules/site/application/ports/site-store.port';

/**
 * O recálculo do "em uso" (Imagens do site RN08; Lista de presentes RN02;
 * decisão 375, T8): quem grava a capa, uma seção ou um presente chama este, para
 * uma escrita não soltar a foto que a outra usa. Depois da escrita, na mesma
 * transação, com o lock das imagens do casamento já tomado.
 */
@Injectable()
export class RecalculateSiteImageUsage {
  constructor(@Inject(SITE_STORE) private readonly store: SiteStore) {}

  execute({ weddingId, now }: { weddingId: string; now: Date }): Promise<void> {
    return this.store.recalculateImageUsage({ weddingId, now });
  }
}
