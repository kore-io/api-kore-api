import {
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiProduces, ApiResponse, ApiTags } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import type { Response } from 'express';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { NotInSupportSession } from '@/modules/access/presentation/http/decorators/not-in-support-session.decorator';
import { NothingToExportErrorBody } from '@/modules/guests/presentation/dto/guests-error.dto';
import { ExportDeclaredGifts } from '@/modules/gifts/application/declarations/export-declared-gifts.use-case';
import { HideDeclaredGift } from '@/modules/gifts/application/declarations/hide-declared-gift.use-case';
import { ListDeclaredGifts } from '@/modules/gifts/application/declarations/list-declared-gifts.use-case';
import { DeclarationNotFoundError } from '@/modules/gifts/domain/gifts.errors';
import {
  DeclaredGiftPageResponse,
  DeclaredGiftsQuery,
} from '@/modules/gifts/presentation/dto/declared-gift.dto';
import { DeclarationNotFoundErrorBody } from '@/modules/gifts/presentation/dto/gifts-error.dto';
import { toHttpError } from '@/modules/gifts/presentation/errors/gifts-http-errors';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Presentes › Informados (F7; Presentes informados RN06 a RN09). */
@ApiTags('gifts')
@Controller('weddings/:weddingId/declared-gifts')
export class DeclaredGiftsController {
  constructor(
    private readonly listDeclaredGifts: ListDeclaredGifts,
    private readonly exportDeclaredGifts: ExportDeclaredGifts,
    private readonly hideDeclaredGift: HideDeclaredGift,
  ) {}

  /** Os ativos ou os ocultos, com os campos conforme o papel (RN08). */
  @Get()
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
  )
  async list(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Query() query: DeclaredGiftsQuery,
  ): Promise<DeclaredGiftPageResponse> {
    try {
      const page = await this.listDeclaredGifts.execute({
        userId: session.userId,
        weddingId,
        hidden: query.hidden === 'true',
        giftId: query.giftId?.toLowerCase() ?? null,
        cursor: query.cursor ?? null,
      });
      return DeclaredGiftPageResponse.from({ page });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** O .xlsx dos ativos, na hora, sem cache (RN09). */
  @Get('export')
  // Ver como o casal: o arquivo leva os dados para fora (Backoffice - acesso RN08).
  @NotInSupportSession()
  @Header('Cache-Control', 'no-store')
  @ApiProduces(XLSX)
  @ApiResponse({
    status: 200,
    description: 'O arquivo.',
    content: { [XLSX]: { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiErrorResponses(
    ...commonErrors({ session: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    NothingToExportErrorBody,
  )
  async export(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    try {
      const file = await this.exportDeclaredGifts.execute({ userId: session.userId, weddingId });
      response.setHeader('Content-Type', XLSX);
      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${file.fileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      );
      return new StreamableFile(file.content);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Ocultar: sai da lista e da exportação, sem apagar (RN07). */
  @Post(':declarationId/hide')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    DeclarationNotFoundErrorBody,
  )
  hide(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Param('declarationId') declarationId: string,
    @Ip() ip: string,
  ): Promise<void> {
    return this.setHidden({ session, weddingId, declarationId, ip, hidden: true });
  }

  /** Reexibir um oculto (RN07). */
  @Post(':declarationId/unhide')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    DeclarationNotFoundErrorBody,
  )
  unhide(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Param('declarationId') declarationId: string,
    @Ip() ip: string,
  ): Promise<void> {
    return this.setHidden({ session, weddingId, declarationId, ip, hidden: false });
  }

  private async setHidden({
    session,
    declarationId,
    ...input
  }: {
    session: AuthenticatedSession;
    weddingId: string;
    declarationId: string;
    ip: string;
    hidden: boolean;
  }): Promise<void> {
    try {
      if (!isUUID(declarationId)) throw new DeclarationNotFoundError();
      await this.hideDeclaredGift.execute({
        ...input,
        userId: session.userId,
        declarationId: declarationId.toLowerCase(),
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
