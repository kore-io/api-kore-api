import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiExtraModels, ApiTags, getSchemaPath } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  ReauthRequiredErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { OwnTransactions } from '@/modules/access/presentation/http/decorators/own-transactions.decorator';
import { PreviewPixQr } from '@/modules/gifts/application/pix-key/preview-pix-qr.use-case';
import { ReadPixQr } from '@/modules/gifts/application/pix-key/read-pix-qr.use-case';
import {
  PixQrDynamicErrorBody,
  PixQrImageTooLargeErrorBody,
  PixQrInvalidErrorBody,
  PixQrUnreadableErrorBody,
} from '@/modules/gifts/presentation/dto/gifts-error.dto';
import {
  PixKeyDataBody,
  PixQrPreviewResponse,
  ReadPixQrBody,
  ReadPixQrResponse,
} from '@/modules/gifts/presentation/dto/pix-key.dto';
import { toHttpError } from '@/modules/gifts/presentation/errors/gifts-http-errors';
import { PixQrUploadGuard } from '@/modules/gifts/presentation/http/guards/pix-qr-upload.guard';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import {
  PixPreviewRateLimitGuard,
  PixQrReadRateLimitGuard,
} from '@/shared/rate-limit/user-rate-limit.guard';

/** A chave Pix dos presentes (F7; Chave Pix do casal): a leitura e o teste do QR. */
@ApiTags('gifts')
@Controller('weddings/:weddingId/pix-key')
export class PixKeyController {
  constructor(
    private readonly readPixQr: ReadPixQr,
    private readonly previewPixQr: PreviewPixQr,
  ) {}

  /** RN03: preencher pela imagem do QR (`file`) ou pelo copia e cola. Nada é gravado. */
  @Post('read-qr')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @UseGuards(PixQrReadRateLimitGuard, PixQrUploadGuard)
  @OwnTransactions()
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiExtraModels(ReadPixQrBody)
  @ApiBody({
    schema: {
      oneOf: [
        {
          type: 'object',
          properties: { file: { type: 'string', format: 'binary' } },
          required: ['file'],
        },
        { $ref: getSchemaPath(ReadPixQrBody) },
      ],
    },
  })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    PixQrImageTooLargeErrorBody,
    PixQrUnreadableErrorBody,
    PixQrDynamicErrorBody,
    PixQrInvalidErrorBody,
  )
  async readQr(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: ReadPixQrBody,
    @Req() request: Request,
  ): Promise<ReadPixQrResponse> {
    try {
      return await this.readPixQr.execute({
        userId: session.userId,
        weddingId,
        image: request.file?.buffer,
        copyPaste: body.copyPaste,
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** RN04: o QR de teste dos dados digitados, sem valor. Nada é gravado. */
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @UseGuards(PixPreviewRateLimitGuard)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    WeddingNotFoundErrorBody,
  )
  async preview(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: PixKeyDataBody,
  ): Promise<PixQrPreviewResponse> {
    try {
      return await this.previewPixQr.execute({
        session,
        weddingId,
        keyType: body.keyType,
        key: body.key,
        holderName: body.holderName,
        city: body.city,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
