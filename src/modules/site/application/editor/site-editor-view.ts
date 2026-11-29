import { Inject, Injectable } from '@nestjs/common';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '@/shared/storage/application/object-storage.port';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { endDateRange } from '@/modules/site/domain/publication';
import { DEFAULT_SONG_QUESTION } from '@/modules/site/domain/public-site';
import {
  isSectionEmpty,
  sectionImageIds,
  type SiteSectionType,
} from '@/modules/site/domain/site-sections';
import {
  SITE_READER,
  type ReadySiteImage,
  type SiteReader,
  type SiteSnapshot,
} from '@/modules/site/application/ports/site-reader.port';

export interface SiteImageRef {
  id: string;
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
}

export interface SiteEditorSection {
  type: SiteSectionType;
  enabled: boolean;
  empty: boolean;
  title: string | null;
  content: Record<string, unknown>;
}

export interface SiteEditorView extends Omit<
  SiteSnapshot,
  'eventDate' | 'endDate' | 'coverImageId' | 'sections' | 'songQuestion' | 'showPlannerCredit'
> {
  /**
   * A assinatura da assessoria (Assinatura RN05 e RN06): nula sem cerimonialista
   * colaboradora; o `name`, nulo quando não passa no predicado (RN03).
   */
  plannerCredit: {
    name: string | null;
    showPlannerCredit: boolean;
    hiddenByKore: boolean;
    canChange: boolean;
  } | null;
  /**
   * A preferência do casamento (Assinatura RN05), também sem colaboradora: o
   * aviso C7-6 do Convidar cerimonialista só aparece com a assinatura não
   * oculta (decisão 277(A)).
   */
  showPlannerCredit: boolean;
  /** A pergunta de música (Música RN01), com o texto padrão quando vazio. */
  songQuestion: { enabled: boolean; text: string };
  eventDate: string | null;
  cover: SiteImageRef | null;
  sections: SiteEditorSection[];
  editable: { names: boolean; eventDate: boolean; state: boolean; slug: boolean };
  /**
   * A tela Publicar o site (Publicação RN01; decisão 217(13)): a chave do
   * servidor e os limites da data de saída do ar, calculados aqui no fuso do
   * casamento; nulos sem data ou sem fuso. O app não repete a conta.
   */
  publication: { endDateMin: string | null; endDateMax: string | null };
}

/** A imagem pronta com os endereços do CDN. */
export function siteImageRef({
  image,
  storage,
}: {
  image: ReadySiteImage;
  storage: ObjectStorage;
}): SiteImageRef {
  return {
    id: image.id,
    url: storage.publicUrl({ key: image.storageKey }),
    thumbUrl: storage.publicUrl({ key: image.thumbKey }),
    width: image.width,
    height: image.height,
  };
}

/**
 * A leitura do Editor (GET …/site; Dados básicos RN11), também a resposta do
 * PATCH. As imagens saem só `ready` (decisão 207, item 3), com o endereço do
 * CDN; o conteúdo troca os ids pelas imagens.
 */
@Injectable()
export class SiteEditorViews {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SITE_READER) private readonly reader: SiteReader,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async build({
    userId,
    weddingId,
  }: {
    userId: string;
    weddingId: string;
  }): Promise<SiteEditorView> {
    const site = await this.reader.read({ weddingId });
    if (!site) throw new Error('Casamento sem leitura na transação do vínculo.');
    const identity = await this.authorization.canManageSiteIdentity({ userId, weddingId });

    const ids = [
      ...(site.coverImageId ? [site.coverImageId] : []),
      ...site.sections.flatMap((section) => sectionImageIds(section)),
    ];
    const ready = new Map(
      (await this.reader.readyImages({ weddingId, ids })).map((image) => [image.id, image]),
    );
    const ref = (id: string | null): SiteImageRef | null => {
      const image = id ? ready.get(id) : undefined;
      return image ? this.ref(image) : null;
    };
    const readyIds = new Set(ready.keys());
    const listedGifts = await this.reader.listedGifts({ weddingId });

    // A data de saída do ar não está no contrato do Editor (Publicação RN01).
    const { coverImageId, sections, eventDate, showPlannerCredit, ...snapshot } = site;
    const collaborator = await this.reader.plannerCollaborator();
    const canChangeCredit =
      (await this.authorization.allowedRole({
        userId,
        weddingId,
        action: 'manage_planner_credit',
      })) !== null;
    const rest: Omit<typeof snapshot, 'endDate'> & { endDate?: Date | null } = { ...snapshot };
    delete rest.endDate;
    const day = eventDate ? eventDate.toISOString().slice(0, 10) : null;
    const range = endDateRange({ eventDate: day, timezone: site.timezone });
    return {
      ...rest,
      eventDate: eventDate ? eventDate.toISOString().slice(0, 10) : null,
      cover: ref(coverImageId),
      sections: sections.map(({ type, enabled, title, content }) => ({
        type,
        enabled,
        empty: isSectionEmpty({ type, content, readyImageIds: readyIds, listedGifts }),
        title,
        content: this.contentView({ type, content, ref }),
      })),
      editable: {
        names: true,
        eventDate: identity,
        state: identity,
        slug: identity && site.publishedAt === null,
      },
      // O texto vazio vale o padrão (Música RN01).
      songQuestion: {
        enabled: site.songQuestion.enabled,
        text: site.songQuestion.text ?? DEFAULT_SONG_QUESTION,
      },
      showPlannerCredit,
      plannerCredit: collaborator && {
        name: collaborator.name,
        showPlannerCredit,
        hiddenByKore: collaborator.hiddenByKore,
        canChange: canChangeCredit,
      },
      publication: {
        endDateMin: range?.min ?? null,
        endDateMax: range?.max ?? null,
      },
    };
  }

  /** Os ids de imagem viram as imagens prontas: `images` em Nossa história e `image` no Dress code. */
  private contentView({
    type,
    content,
    ref,
  }: {
    type: SiteSectionType;
    content: Record<string, unknown>;
    ref: (id: string | null) => SiteImageRef | null;
  }): Record<string, unknown> {
    const ids = sectionImageIds({ type, content });
    const without = (key: string) =>
      Object.fromEntries(Object.entries(content).filter(([name]) => name !== key));
    if (type === 'story')
      return {
        ...without('imageIds'),
        images: ids.map((id) => ref(id)).filter((image) => image !== null),
      };
    if (type === 'dress_code') return { ...without('imageId'), image: ref(ids[0] ?? null) };
    return content;
  }

  private ref(image: ReadySiteImage): SiteImageRef {
    return siteImageRef({ image, storage: this.storage });
  }
}

/** GET …/site: a leitura do Editor (Dados básicos RN11). Abrir conta como atividade (interceptor). */
@Injectable()
export class GetSiteEditor {
  constructor(
    private readonly authorization: WeddingAuthorization,
    private readonly views: SiteEditorViews,
  ) {}

  async execute({
    userId,
    weddingId,
  }: {
    userId: string;
    weddingId: string;
  }): Promise<SiteEditorView> {
    await this.authorization.require({ userId, weddingId, action: 'manage_site' });
    return this.views.build({ userId, weddingId });
  }
}
