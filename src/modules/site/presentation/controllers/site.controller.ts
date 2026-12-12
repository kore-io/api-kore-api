import { Body, Controller, Get, Param, ParseEnumPipe, Patch, Put } from '@nestjs/common';
import { validationError } from '@/shared/http/validation-errors';
import { UpdateSiteSection } from '@/modules/site/application/editor/update-site-section.use-case';
import { SITE_SECTION_TYPES, type SiteSectionType } from '@/modules/site/domain/site-sections';
import { ApiTags } from '@nestjs/swagger';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  RecentAccessChangeErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { GetSiteEditor } from '@/modules/site/application/editor/site-editor-view';
import { UpdateSiteBasics } from '@/modules/site/application/editor/update-site-basics.use-case';
import { UpdateSiteAppearance } from '@/modules/site/application/editor/update-site-appearance.use-case';
import {
  SiteAppearanceResponse,
  UpdateSiteAppearanceBody,
} from '@/modules/site/presentation/dto/site-appearance.dto';
import {
  ContrastTooLowErrorBody,
  EndDateOutOfRangeErrorBody,
  SiteFieldNotAllowedErrorBody,
  SiteImageNotFoundErrorBody,
  SiteSlugLockedErrorBody,
  SitePaymentPendingErrorBody,
  SiteSlugUnavailableErrorBody,
} from '@/modules/site/presentation/dto/site-error.dto';
import { toHttpError } from '@/modules/site/presentation/errors/site-http-errors';
import {
  SiteBasicsResponse,
  SiteEditorResponse,
  SiteSectionResponse,
  SiteSongQuestionResponse,
  UpdateSiteBody,
  UpdateSiteSectionBody,
  UpdateSongQuestionBody,
} from '@/modules/site/presentation/dto/site.dto';
import { FrozenDuringAccountDeletion } from '@/modules/access/presentation/http/decorators/frozen-during-account-deletion.decorator';
import { AccountDeletionScheduledErrorBody } from '@/modules/access/presentation/dto/account-deletion-error.dto';
import { UpdateSongQuestion } from '@/modules/site/application/editor/update-song-question.use-case';

/** Editor do site (F2): leitura e Dados básicos. */
@ApiTags('site')
@Controller('weddings/:weddingId/site')
export class SiteController {
  constructor(
    private readonly getEditor: GetSiteEditor,
    private readonly updateBasics: UpdateSiteBasics,
    private readonly updateAppearance: UpdateSiteAppearance,
    private readonly updateSection: UpdateSiteSection,
    private readonly updateSongQuestion: UpdateSongQuestion,
  ) {}

  /** A pergunta de música do RSVP: ligada e o texto (Música RN01 e RN02). */
  @Put('song-question')
  @FrozenDuringAccountDeletion({ field: 'pixKeyWarningConfirmed' })
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    RecentAccessChangeErrorBody,
  )
  async songQuestion(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: UpdateSongQuestionBody,
  ): Promise<SiteSongQuestionResponse> {
    try {
      return await this.updateSongQuestion.execute({
        userId: session.userId,
        weddingId,
        enabled: body.enabled,
        text: body.text,
        pixKeyWarningConfirmed: body.pixKeyWarningConfirmed,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Grava uma seção inteira: ligada, título e conteúdo (Seções RN04 a RN13). */
  @Put('sections/:type')
  @FrozenDuringAccountDeletion({ field: 'pixKeyWarningConfirmed' })
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    SiteImageNotFoundErrorBody,
    RecentAccessChangeErrorBody,
  )
  async section(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Param(
      'type',
      new ParseEnumPipe(Object.fromEntries(SITE_SECTION_TYPES.map((type) => [type, type])), {
        exceptionFactory: () =>
          validationError({
            errors: [{ path: 'type', code: 'IS_IN', params: { values: [...SITE_SECTION_TYPES] } }],
          }),
      }),
    )
    type: SiteSectionType,
    @Body() body: UpdateSiteSectionBody,
  ): Promise<SiteSectionResponse> {
    try {
      return await this.updateSection.execute({
        userId: session.userId,
        weddingId,
        type,
        enabled: body.enabled,
        title: body.title,
        content: body.content,
        pixKeyWarningConfirmed: body.pixKeyWarningConfirmed,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Grava a Aparência inteira, com o guarda-corpo de contraste (Aparência RN01 a RN07). */
  @Put('appearance')
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    ContrastTooLowErrorBody,
  )
  async appearance(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: UpdateSiteAppearanceBody,
  ): Promise<SiteAppearanceResponse> {
    try {
      return await this.updateAppearance.execute({
        userId: session.userId,
        weddingId,
        input: body,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Tudo o que o Editor mostra, numa chamada (Dados básicos RN11). */
  @Get()
  @ApiErrorResponses(
    ...commonErrors({ session: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
  )
  async get(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
  ): Promise<SiteEditorResponse> {
    try {
      const view = await this.getEditor.execute({ userId: session.userId, weddingId });
      return SiteEditorResponse.from({ view });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Grava os Dados básicos; só o enviado muda (Dados básicos RN02 a RN10). */
  @Patch()
  @FrozenDuringAccountDeletion({ field: 'pixKeyWarningConfirmed' })
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    SiteFieldNotAllowedErrorBody,
    SiteImageNotFoundErrorBody,
    SiteSlugLockedErrorBody,
    SitePaymentPendingErrorBody,
    SiteSlugUnavailableErrorBody,
    EndDateOutOfRangeErrorBody,
    RecentAccessChangeErrorBody,
  )
  async patch(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: UpdateSiteBody,
  ): Promise<SiteBasicsResponse> {
    try {
      const view = await this.updateBasics.execute({
        userId: session.userId,
        weddingId,
        input: body,
        now: new Date(),
      });
      return SiteBasicsResponse.from({ view });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
