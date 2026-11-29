import { Inject, Injectable } from '@nestjs/common';
import { SiteExpiredError, SiteUnavailableError } from '@/modules/site/domain/site.errors';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '@/shared/storage/application/object-storage.port';
import {
  BACKGROUND_MODES,
  evaluateAppearance,
  type BackgroundMode,
} from '@/modules/site/domain/appearance';
import { coupleNames } from '@/modules/site/domain/public-site';
import {
  SITE_SECTION_TYPES,
  isSectionEmpty,
  sectionImageIds,
  type SectionContent,
} from '@/modules/site/domain/site-sections';
import {
  SITE_READER,
  type ReadySiteImage,
  type SiteReader,
  type SiteSnapshot,
} from '@/modules/site/application/ports/site-reader.port';
import {
  SITE_PREVIEW_STORE,
  type SitePreviewStore,
} from '@/modules/site/application/ports/site-preview-store.port';
import { PreviewSessions } from '@/modules/site/application/preview/preview-sessions.service';
import {
  PUBLIC_SITE_READER,
  type PartySiteView,
  type PublicSiteImage,
  type PublicSiteReader,
  type PublicSiteRow,
} from '@/modules/site/application/ports/public-site-reader.port';
import { PublicSiteVisit } from '@/modules/site/application/public-site/public-site-visit.service';
import {
  PUBLIC_GIFTS_READER,
  type PublicGiftList,
  type PublicGiftsReader,
} from '@/modules/site/application/ports/public-gifts-reader.port';
import { giftSectionState } from '@/modules/site/domain/gift-section';

export interface PublicImage {
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
}

export interface PublicSection {
  type: string;
  title?: string | null;
  /** Só na Cerimônia, para o visitante: o cartão fechado, sem conteúdo (RN05). */
  locked?: boolean;
  content?: Record<string, unknown>;
}

export interface PublicSiteView {
  slug: string;
  names: string;
  eventDate: string | null;
  city: string;
  state: string;
  timezone: string;
  appearance: {
    fontPairKey: string;
    primaryColor: string;
    primaryForeground: string;
    accentColor: string;
    backgroundMode: string;
  };
  cover: { url: string; width: number; height: number } | null;
  viewer:
    | { kind: 'visitor'; party: null; preview: null }
    | { kind: 'party'; party: { name: string }; preview: null }
    | {
        kind: 'preview';
        party: { name: string } | null;
        preview: {
          as: 'visitor' | 'party';
          /** O site já foi publicado: a barra diz "Prévia do site." (RN06). */
          published: boolean;
          /** A voz da barra, pelo papel de quem gerou a prévia (RN06). */
          audience: 'couple' | 'planner';
        };
      };
  /** Só para o grupo identificado (RN05 e RN10). */
  contact: { whatsapp: string | null; email: string | null } | null;
  sections: PublicSection[];
  /** "Assessoria: {name}" no rodapé, para todos (Assinatura RN01 e RN02). */
  plannerCredit: { name: string } | null;
}

export interface PublicSiteRead {
  view: PublicSiteView;
  /** O cookie do grupo que não vale mais, para apagar (RN06). */
  staleCookie: string | null;
}

type LiveSite = PublicSiteRow & { live: true };

/**
 * GET /v1/sites/{slug} (Site público RN04 a RN06): o recorte é do servidor. O
 * visitante lê pela função do banco que não devolve locais nem contato; o
 * grupo identificado (cookie assinado, conferido a cada leitura) recebe também
 * os locais, o contato e o nome do grupo. Cookie que não vale mais (versão do
 * link, lixeira, outro casamento) é apagado e a leitura segue como visitante.
 * Rascunho é SITE_DRAFT sem dado nenhum; endereço que não existe ou casamento
 * fora do ar, SITE_NOT_FOUND. A prévia vem antes, sem o limite da visita
 * (PublicSiteVisit).
 */
@Injectable()
export class GetPublicSite {
  constructor(
    @Inject(PUBLIC_SITE_READER) private readonly reader: PublicSiteReader,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly previews: PreviewSessions,
    @Inject(SITE_READER) private readonly siteReader: SiteReader,
    @Inject(SITE_PREVIEW_STORE) private readonly previewStore: SitePreviewStore,
    private readonly visit: PublicSiteVisit,
    @Inject(PUBLIC_GIFTS_READER) private readonly gifts: PublicGiftsReader,
  ) {}

  async execute({
    slug,
    cookies,
    ip,
    now = new Date(),
  }: {
    slug: string;
    cookies: Record<string, string | undefined>;
    ip: string;
    now?: Date;
  }): Promise<PublicSiteRead> {
    // A prévia vale mais que o cookie de um grupo e também mostra o rascunho
    // (Pré-visualização RN05). Lida pela transação com o userId do cookie: a
    // RLS confere o vínculo de novo. Grupo que foi para a lixeira: segue sem prévia.
    const preview = await this.previews.within({
      slug,
      cookies,
      now,
      work: async ({ weddingId, claims }) => {
        const snapshot = await this.siteReader.read({ weddingId });
        if (!snapshot) return null;
        const party =
          claims.mode === 'party' && claims.partyId
            ? await this.previewStore.activeParty({ weddingId, partyId: claims.partyId })
            : null;
        if (claims.mode === 'party' && !party) return null;
        const ids = [
          ...(snapshot.coverImageId ? [snapshot.coverImageId] : []),
          ...snapshot.sections.flatMap((section) => sectionImageIds(section)),
        ];
        const images = await this.siteReader.readyImages({ weddingId, ids });
        // A prévia mostra a assinatura com as mesmas condições (Assinatura RN04).
        const plannerCredit = await this.reader.plannerCredit();
        const gifts = await this.gifts.forPreview({ weddingId, now });
        return { snapshot, images, party, plannerCredit, gifts };
      },
    });
    if (preview) {
      const { snapshot, images, party, plannerCredit, gifts } = preview.value;
      const site = liveFromSnapshot({
        weddingId: preview.context.weddingId,
        snapshot,
        images,
        plannerCredit,
      });
      const partyView = party && previewPartyView({ snapshot, partyName: party.name });
      const view = this.view({ site, party: partyView, gifts });
      return {
        view: {
          ...view,
          viewer: {
            kind: 'preview',
            party: party ? { name: party.name } : null,
            preview: {
              as: preview.context.claims.mode,
              published: snapshot.publishedAt !== null,
              audience: preview.context.role === 'owner' ? 'couple' : 'planner',
            },
          },
        },
        staleCookie: null,
      };
    }

    const { site, party, staleCookie } = await this.visit.execute({ slug, cookies, ip });

    const gifts = await this.gifts.forSite({ weddingId: site.weddingId, now });
    return { view: this.view({ site, party, gifts }), staleCookie };
  }

  private view({
    site,
    party,
    gifts,
  }: {
    site: LiveSite;
    party: PartySiteView | null;
    gifts: PublicGiftList | null;
  }): PublicSiteView {
    const images = new Map(site.images.map((image) => [image.id, image]));
    const image = (id: string | null): PublicImage | null => {
      const found = id ? images.get(id) : undefined;
      return found ? this.publicImage(found) : null;
    };
    const cover = image(site.coverImageId);
    const backgroundMode: BackgroundMode = BACKGROUND_MODES.includes(
      site.backgroundMode as BackgroundMode,
    )
      ? (site.backgroundMode as BackgroundMode)
      : 'cream';
    return {
      slug: site.slug,
      names: coupleNames({ partners: site.partners }),
      eventDate: site.eventDate,
      city: site.city,
      state: site.state,
      timezone: site.timezone,
      appearance: {
        fontPairKey: site.fontPairKey,
        primaryColor: site.primaryColor,
        primaryForeground: evaluateAppearance({
          primaryColor: site.primaryColor,
          accentColor: site.accentColor,
          backgroundMode,
        }).primaryForeground,
        accentColor: site.accentColor,
        backgroundMode,
      },
      cover: cover && { url: cover.url, width: cover.width, height: cover.height },
      viewer: party
        ? { kind: 'party', party: { name: party.partyName }, preview: null }
        : { kind: 'visitor', party: null, preview: null },
      contact: party ? { whatsapp: party.contactWhatsapp, email: party.contactEmail } : null,
      // Presentes vem depois da FAQ (Seções RN01; Presentes no site RN01).
      sections: [...this.sections({ site, image, party }), ...giftsSection(gifts)],
      plannerCredit: site.plannerCredit ? { name: site.plannerCredit } : null,
    };
  }

  /**
   * Só as ligadas e com conteúdo, na ordem fixa (Seções RN01 e RN03; Site
   * público RN10). No site, a contagem fica no topo, junto dos nomes.
   */
  private sections({
    site,
    image,
    party,
  }: {
    site: LiveSite;
    image: (id: string | null) => PublicImage | null;
    party: PartySiteView | null;
  }): PublicSection[] {
    const ready = new Set(site.images.map((item) => item.id));
    const ordered = [
      ...site.sections.filter((section) => section.type === 'countdown'),
      ...site.sections.filter((section) => section.type !== 'countdown'),
    ];
    return ordered.flatMap(({ type, title, content }): PublicSection[] => {
      // A contagem some sem data (Seções RN06).
      if (type === 'countdown') return site.eventDate ? [{ type }] : [];
      if (type === 'ceremony') {
        if (Number(content.venueCount) === 0) return [];
        // Só o grupo vê os locais, as datas, os horários e os endereços (RN05).
        return party
          ? [{ type, title, locked: false, content: { venues: party.venues } }]
          : [{ type, title, locked: true }];
      }
      if (isSectionEmpty({ type, content, readyImageIds: ready })) return [];
      return [{ type, title, content: this.visitorContent({ type, content, image }) }];
    });
  }

  private visitorContent({
    type,
    content,
    image,
  }: {
    type: string;
    content: SectionContent;
    image: (id: string | null) => PublicImage | null;
  }): Record<string, unknown> {
    if (type === 'story')
      return {
        text: content.text,
        images: sectionImageIds({ type, content })
          .map((id) => image(id))
          .filter((item) => item !== null),
      };
    if (type === 'dress_code')
      return {
        text: content.text,
        image: image(sectionImageIds({ type, content })[0] ?? null),
      };
    return content;
  }

  private publicImage(image: PublicSiteImage): PublicImage {
    return {
      url: this.storage.publicUrl({ key: image.storageKey }),
      thumbUrl: this.storage.publicUrl({ key: image.thumbKey }),
      width: image.width,
      height: image.height,
    };
  }
}

export type SiteLinkPreview =
  | {
      state: 'published';
      title: string;
      description: string;
      image: { url: string; width: number; height: number } | null;
    }
  | { state: 'generic'; title: null; description: null; image: null };

/**
 * GET /v1/public/sites/{slug}/preview (Site público RN09): a prévia do link
 * (Open Graph). Nunca local, horário nem data; rascunho e endereço que não
 * existe saem iguais, a prévia genérica do Kore. O site fora do ar responde
 * como o site (decisão 275): bloqueado, 423 SITE_UNAVAILABLE (Casamento
 * bloqueado RN05); expirado ou com a exclusão agendada, 410 SITE_EXPIRED
 * (Data de saída do ar RN08), sem dado do casal.
 */
@Injectable()
export class GetSiteLinkPreview {
  constructor(
    @Inject(PUBLIC_SITE_READER) private readonly reader: PublicSiteReader,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async execute({ slug }: { slug: string }): Promise<SiteLinkPreview> {
    const site = await this.reader.bySlug({ slug });
    if (site && !site.live && site.siteState === 'unavailable') throw new SiteUnavailableError();
    if (site && !site.live && site.siteState === 'expired') throw new SiteExpiredError();
    if (!site?.live) return { state: 'generic', title: null, description: null, image: null };
    const names = coupleNames({ partners: site.partners });
    const cover = site.images.find((image) => image.id === site.coverImageId);
    return {
      state: 'published',
      title: names,
      description: `Site do casamento de ${names}.`,
      // A og.jpg, 1200 × 630 e até 300 KB (decisão 207, item 11); nunca a display.jpg.
      image: cover
        ? { url: this.storage.publicUrl({ key: cover.ogKey }), width: 1200, height: 630 }
        : null,
    };
  }
}

/** A seção Presentes, quando aparece (Presentes no site RN02): o título e o estado. */
function giftsSection(gifts: PublicGiftList | null): PublicSection[] {
  const state = gifts && giftSectionState(gifts);
  return gifts && state ? [{ type: 'gifts', title: gifts.title, content: { state } }] : [];
}

/**
 * O site lido na prévia (transação com a RLS) no formato da função pública:
 * só as seções ligadas da F2 e, da Cerimônia, só a quantidade de locais (o
 * recorte segue o modo escolhido na barra).
 */
function liveFromSnapshot({
  weddingId,
  snapshot,
  images,
  plannerCredit,
}: {
  weddingId: string;
  snapshot: SiteSnapshot;
  images: readonly ReadySiteImage[];
  plannerCredit: string | null;
}): LiveSite {
  return {
    status: snapshot.status,
    live: true,
    weddingId,
    slug: snapshot.slug ?? '',
    eventDate: snapshot.eventDate ? snapshot.eventDate.toISOString().slice(0, 10) : null,
    city: snapshot.city ?? '',
    state: snapshot.state ?? '',
    timezone: snapshot.timezone ?? '',
    fontPairKey: snapshot.appearance.fontPairKey,
    primaryColor: snapshot.appearance.primaryColor,
    accentColor: snapshot.appearance.accentColor,
    backgroundMode: snapshot.appearance.backgroundMode,
    coverImageId: snapshot.coverImageId,
    partners: snapshot.partners.map((partner) => partner.name),
    sections: snapshot.sections
      .filter((section) => section.enabled && SITE_SECTION_TYPES.includes(section.type))
      .map(({ type, title, content }) => ({
        type,
        title,
        content:
          type === 'ceremony'
            ? { venueCount: Array.isArray(content.venues) ? content.venues.length : 0 }
            : content,
      })),
    images: images.map((image) => ({ ...image })),
    plannerCredit,
  };
}

/** Prévia como grupo: o que aquele grupo veria (Pré-visualização RN05). */
function previewPartyView({
  snapshot,
  partyName,
}: {
  snapshot: SiteSnapshot;
  partyName: string;
}): PartySiteView {
  const ceremony = snapshot.sections.find((section) => section.type === 'ceremony');
  const venues = Array.isArray(ceremony?.content.venues)
    ? (ceremony.content.venues as Record<string, unknown>[])
    : [];
  return {
    partyName,
    contactWhatsapp: snapshot.contactWhatsapp,
    contactEmail: snapshot.contactEmail,
    venues,
  };
}
