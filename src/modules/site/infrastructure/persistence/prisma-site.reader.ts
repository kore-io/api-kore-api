import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  PlannerCollaboratorCredit,
  ReadySiteImage,
  SiteReader,
  SiteSnapshot,
} from '@/modules/site/application/ports/site-reader.port';
import {
  SITE_SECTION_TYPES,
  type SectionContent,
  type SiteSectionType,
} from '@/modules/site/domain/site-sections';

import { creditNameForSite } from '@/modules/access/domain/profiles/planner-profile';

const LOCALE = 'pt-BR';

/** Na transação da requisição, com a RLS ligada. */
@Injectable()
export class PrismaSiteReader implements SiteReader {
  constructor(private readonly tenant: TenantTransaction) {}

  async read({ weddingId }: { weddingId: string }): Promise<SiteSnapshot | null> {
    const wedding = await this.tenant.client().wedding.findFirst({
      where: { id: weddingId },
      include: {
        partners: { orderBy: { slot: 'asc' } },
        sections: {
          where: { type: { in: [...SITE_SECTION_TYPES] } },
          orderBy: { position: 'asc' },
          include: { contents: { where: { locale: LOCALE } } },
        },
      },
    });
    if (!wedding) return null;
    return {
      status: wedding.status,
      publishedAt: wedding.publishedAt,
      endDate: wedding.endDate,
      siteUpdatedAt: wedding.siteUpdatedAt,
      partners: wedding.partners.map((partner) => ({
        id: partner.id,
        name: partner.displayName,
        title: partner.title,
      })),
      eventDate: wedding.eventDate,
      city: wedding.city,
      state: wedding.state,
      timezone: wedding.timezone,
      slug: wedding.slug,
      contactWhatsapp: wedding.contactWhatsapp,
      contactEmail: wedding.contactEmail,
      coverImageId: wedding.coverImageId,
      songQuestion: { enabled: wedding.songQuestionEnabled, text: wedding.songQuestionText },
      showPlannerCredit: wedding.showPlannerCredit,
      // Fora da lápide, a aparência nunca é nula (chk_weddings_site_tombstone).
      appearance: {
        fontPairKey: wedding.fontPairKey ?? 'romantico',
        starterPaletteKey: wedding.starterPaletteKey,
        primaryColor: wedding.primaryColor ?? '#A94F37',
        accentColor: wedding.accentColor ?? '#7A8B69',
        backgroundMode: wedding.backgroundMode ?? 'cream',
      },
      sections: wedding.sections.map((section) => ({
        type: section.type as SiteSectionType,
        enabled: section.enabled,
        title: section.title,
        content: (section.contents[0]?.content ?? {}) as SectionContent,
      })),
    };
  }

  async giftImageIds({ weddingId }: { weddingId: string }): Promise<string[]> {
    const gifts = await this.tenant.client().gift.findMany({
      where: { weddingId, imageId: { not: null } },
      select: { imageId: true },
    });
    return gifts.flatMap(({ imageId }) => (imageId ? [imageId] : []));
  }

  listedGifts({ weddingId }: { weddingId: string }): Promise<number> {
    return this.tenant.client().gift.count({
      where: { weddingId, deletedAt: null, closedAt: null },
    });
  }

  async plannerCollaborator(): Promise<PlannerCollaboratorCredit | null> {
    // A mesma base da wedding_planner_credit (Assinatura RN02): uma regra só.
    const [row] = await this.tenant.client().$queryRaw<
      { credit_name: string | null; hidden_by_kore: boolean }[]
    >`SELECT credit_name, hidden_by_kore FROM session_wedding_planner_collaborator()`;
    return row
      ? { name: creditNameForSite({ raw: row.credit_name }), hiddenByKore: row.hidden_by_kore }
      : null;
  }

  async awaitingPayment({ weddingId }: { weddingId: string }): Promise<boolean> {
    const [row] = await this.tenant.client().$queryRaw<{ awaiting: boolean | null }[]>`
      SELECT wedding_awaiting_payment(${weddingId}::uuid) AS awaiting`;
    return row?.awaiting ?? false;
  }

  async readyImages({
    weddingId,
    ids,
  }: {
    weddingId: string;
    ids: readonly string[];
  }): Promise<ReadySiteImage[]> {
    if (ids.length === 0) return [];
    const images = await this.tenant.client().siteImage.findMany({
      where: { weddingId, status: 'ready', id: { in: [...ids] } },
      select: {
        id: true,
        storageKey: true,
        thumbKey: true,
        ogKey: true,
        width: true,
        height: true,
      },
    });
    // `ready` sempre tem as versões e as medidas (chk_site_images_ready).
    return images.map((image) => ({
      id: image.id,
      storageKey: image.storageKey,
      thumbKey: image.thumbKey ?? image.storageKey,
      ogKey: image.ogKey ?? image.storageKey,
      width: image.width ?? 0,
      height: image.height ?? 0,
    }));
  }
}
