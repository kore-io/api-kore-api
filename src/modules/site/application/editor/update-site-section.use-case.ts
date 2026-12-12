import { Inject, Injectable } from '@nestjs/common';
import { ConfirmPixLikeText } from '@/modules/gifts/application/pix-key/confirm-pix-like-text.use-case';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  SECTION_LIMITS,
  normalizeSiteText,
  sectionImageIds,
  type SiteSectionType,
} from '@/modules/site/domain/site-sections';
import {
  SiteFieldsInvalidError,
  SiteImageNotFoundError,
  type SiteFieldIssue,
} from '@/modules/site/domain/site.errors';
import {
  SITE_IMAGE_STORE,
  type SiteImageStore,
} from '@/modules/site/application/ports/site-image-store.port';
import { SITE_READER, type SiteReader } from '@/modules/site/application/ports/site-reader.port';
import { SITE_STORE, type SiteStore } from '@/modules/site/application/ports/site-store.port';
import { validateSectionContent } from './section-content.validation';
import { SiteEditorViews, type SiteEditorSection } from './site-editor-view';
import { RecalculateSiteImageUsage } from '@/modules/site/application/images/recalculate-site-image-usage.service';

/**
 * PUT …/site/sections/{type} (Seções RN04 a RN13): grava a seção inteira. O
 * `content` é validado pelo DTO do tipo, as imagens precisam ser `ready` deste
 * casamento (decisão 207, item 3) e, na mesma transação, com o lock do
 * casamento, o "em uso" das imagens é recalculado (Imagens do site RN08).
 */
@Injectable()
export class UpdateSiteSection {
  constructor(
    private readonly authorization: WeddingAuthorization,
    private readonly views: SiteEditorViews,
    @Inject(SITE_READER) private readonly reader: SiteReader,
    @Inject(SITE_STORE) private readonly store: SiteStore,
    @Inject(SITE_IMAGE_STORE) private readonly images: SiteImageStore,
    private readonly imageUsage: RecalculateSiteImageUsage,
    private readonly pixLikeText: ConfirmPixLikeText,
  ) {}

  async execute({
    userId,
    weddingId,
    type,
    enabled,
    title,
    content,
    pixKeyWarningConfirmed = false,
    now,
  }: {
    userId: string;
    weddingId: string;
    type: SiteSectionType;
    enabled: boolean;
    title: string | null;
    content: unknown;
    /** A pessoa confirmou o aviso de texto com chave Pix (Agradecimento RN11). */
    pixKeyWarningConfirmed?: boolean;
    now: Date;
  }): Promise<SiteEditorSection> {
    await this.authorization.require({ userId, weddingId, action: 'manage_site' });

    // A contagem não tem título; as outras, de 1 a 80 (RN02 e RN12).
    const issues: SiteFieldIssue[] = [];
    const cleanTitle = title === null ? null : normalizeSiteText({ value: title });
    if (type === 'countdown') {
      if (cleanTitle !== null) issues.push({ path: 'title', code: 'IS_EMPTY', params: {} });
    } else if (!cleanTitle) issues.push({ path: 'title', code: 'IS_NOT_EMPTY', params: {} });
    else if (cleanTitle.length > SECTION_LIMITS.title)
      issues.push({ path: 'title', code: 'MAX_LENGTH', params: { max: SECTION_LIMITS.title } });
    const validated = await validateSectionContent({ type, content });
    if (!validated.ok) issues.push(...validated.errors);
    if (issues.length > 0 || !validated.ok) throw new SiteFieldsInvalidError({ issues });

    // O mesmo lock do limite, da rotina e dos Dados básicos (S4 RN07 e RN08).
    await this.images.lockWedding({ weddingId });
    const ids = sectionImageIds({ type, content: validated.content });
    const ready = new Set(
      (await this.reader.readyImages({ weddingId, ids })).map((image) => image.id),
    );
    const refused = [...new Set(ids.filter((id) => !ready.has(id)))];
    if (refused.length > 0) throw new SiteImageNotFoundError({ imageIds: refused });

    // RN11: o aviso confirmado vai ao log e aos outros donos; nas 48 h, 409.
    if (pixKeyWarningConfirmed)
      await this.pixLikeText.execute({ userId, weddingId, fields: [type], now });
    await this.store.updateSection({
      weddingId,
      type,
      enabled,
      title: cleanTitle,
      content: validated.content,
      now,
    });
    await this.imageUsage.execute({ weddingId, now });
    const view = await this.views.build({ userId, weddingId });
    const section = view.sections.find((item) => item.type === type);
    if (!section) throw new Error('Seção da F2 sem linha no casamento.');
    return section;
  }
}
