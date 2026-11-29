import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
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
import { CancelPixKey } from '@/modules/gifts/application/pix-key/cancel-pix-key.use-case';
import { ConfirmPixKey } from '@/modules/gifts/application/pix-key/confirm-pix-key.use-case';
import {
  GetPixKey,
  type PixKeyScreen,
} from '@/modules/gifts/application/pix-key/get-pix-key.use-case';
import { PreviewPixQr } from '@/modules/gifts/application/pix-key/preview-pix-qr.use-case';
import { ReadPixQr } from '@/modules/gifts/application/pix-key/read-pix-qr.use-case';
import { RequestPixKey } from '@/modules/gifts/application/pix-key/request-pix-key.use-case';
import {
  PixQrDynamicErrorBody,
  PixQrImageTooLargeErrorBody,
  PixQrInvalidErrorBody,
  PixQrUnreadableErrorBody,
  WeddingPixKeyLinkExpiredErrorBody,
  WeddingPixKeyLockedErrorBody,
  WeddingPixKeyNotFoundErrorBody,
  WeddingPixKeyPendingErrorBody,
} from '@/modules/gifts/presentation/dto/gifts-error.dto';
import {
  ConfirmWeddingPixKeyBody,
  PixKeyDataBody,
  PixKeyHolderBody,
  PixQrPreviewResponse,
  ReadPixQrBody,
  ReadPixQrResponse,
  WeddingPixKeyConfirmedResponse,
  WeddingPixKeyRequestedResponse,
  WeddingPixKeyResponse,
} from '@/modules/gifts/presentation/dto/pix-key.dto';
import { WeddingPixKeyNotFoundError } from '@/modules/gifts/domain/gifts.errors';
import { toHttpError } from '@/modules/gifts/presentation/errors/gifts-http-errors';
import { PixQrUploadGuard } from '@/modules/gifts/presentation/http/guards/pix-qr-upload.guard';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import {
  PixPreviewRateLimitGuard,
  PixQrReadRateLimitGuard,
} from '@/shared/rate-limit/user-rate-limit.guard';

const iso = (date: Date | null) => date?.toISOString() ?? null;

function toResponse(screen: PixKeyScreen): WeddingPixKeyResponse {
  const { current, pending, history, recentAccessChange } = screen;
  return {
    restricted: screen.restricted,
    current: current && { ...current, activeFrom: iso(current.activeFrom) },
    pending: pending && {
      id: pending.id,
      kind: pending.kind,
      status: pending.status,
      keyType: pending.keyType,
      keyMasked: pending.keyMasked,
      holderName: pending.holderName,
      city: pending.city,
      requestedAt: pending.requestedAt.toISOString(),
      confirmExpiresAt: iso(pending.confirmExpiresAt),
      activeFrom: iso(pending.activeFrom),
      requestedBy: pending.requestedBy,
    },
    changeInProgressUntil: iso(screen.changeInProgressUntil),
    history:
      history &&
      history.map((row) => ({
        id: row.id,
        requestedAt: row.createdAt.toISOString(),
        requestedByName: row.requestedByName,
        kind: row.kind,
        status: row.effectiveStatus,
        keyType: row.keyType,
        keyMasked: row.keyMasked,
        previousKeyMasked: row.previousKeyMasked,
        holderName: row.holderName,
        city: row.city,
        activeFrom: iso(row.activeFrom),
        canceledAt: iso(row.canceledAt),
        cancelReason: row.cancelReason,
      })),
    recentAccessChangeUntil: iso(recentAccessChange?.availableAt ?? null),
    recentAccessChangeCause: recentAccessChange?.cause ?? null,
  };
}

/** A chave Pix dos presentes (F7; Chave Pix do casal). */
@ApiTags('gifts')
@Controller('weddings/:weddingId/pix-key')
export class PixKeyController {
  constructor(
    private readonly readPixQr: ReadPixQr,
    private readonly previewPixQr: PreviewPixQr,
    private readonly getPixKey: GetPixKey,
    private readonly requestPixKey: RequestPixKey,
    private readonly confirmPixKey: ConfirmPixKey,
    private readonly cancelPixKey: CancelPixKey,
  ) {}

  /**
   * RN01, RN07, RN12 e RN15: a chave em vigor e, às pessoas donas, a pendência,
   * o histórico e a trava, sempre mascaradas. Não grava nada.
   */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiErrorResponses(...commonErrors({ session: true }), WeddingNotFoundErrorBody)
  async read(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
  ): Promise<WeddingPixKeyResponse> {
    try {
      return toResponse(
        await this.getPixKey.execute({ userId: session.userId, weddingId, now: new Date() }),
      );
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /**
   * RN06 e RN07: a primeira chave ou a troca; o link de 30 minutos vai a quem
   * pediu. A mesma chave da ativa vira mudança de nome ou cidade.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    WeddingNotFoundErrorBody,
    WeddingPixKeyPendingErrorBody,
    WeddingPixKeyLockedErrorBody,
  )
  async request(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: PixKeyDataBody,
    @Ip() ip: string,
  ): Promise<WeddingPixKeyRequestedResponse> {
    return this.requested({
      session,
      weddingId,
      key: { type: body.keyType, value: body.key },
      holderName: body.holderName,
      city: body.city,
      ip,
    });
  }

  /** RN08: só o nome e a cidade, com a chave ativa; vale na confirmação. */
  @Post('holder')
  @HttpCode(HttpStatus.CREATED)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    WeddingNotFoundErrorBody,
    WeddingPixKeyNotFoundErrorBody,
    WeddingPixKeyPendingErrorBody,
    WeddingPixKeyLockedErrorBody,
  )
  async requestHolder(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: PixKeyHolderBody,
    @Ip() ip: string,
  ): Promise<WeddingPixKeyRequestedResponse> {
    return this.requested({
      session,
      weddingId,
      key: null,
      holderName: body.holderName,
      city: body.city,
      ip,
    });
  }

  /** RN07: a confirmação pelo token do e-mail, na sessão de quem pediu. */
  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    WeddingPixKeyNotFoundErrorBody,
    WeddingPixKeyLockedErrorBody,
    WeddingPixKeyLinkExpiredErrorBody,
  )
  async confirm(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: ConfirmWeddingPixKeyBody,
    @Ip() ip: string,
  ): Promise<WeddingPixKeyConfirmedResponse> {
    try {
      const confirmed = await this.confirmPixKey.execute({
        userId: session.userId,
        weddingId,
        token: body.token,
        ip,
        now: new Date(),
      });
      return { ...confirmed, activeFrom: confirmed.activeFrom.toISOString() };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** RN10: cancelar pelo app o pedido de qualquer tipo que ainda não vale. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    WeddingNotFoundErrorBody,
    WeddingPixKeyNotFoundErrorBody,
  )
  async cancel(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Param(
      'id',
      new ParseUUIDPipe({ exceptionFactory: () => toHttpError(new WeddingPixKeyNotFoundError()) }),
    )
    id: string,
    @Ip() ip: string,
  ): Promise<void> {
    try {
      await this.cancelPixKey.execute({ session, weddingId, id, ip, now: new Date() });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  private async requested(
    input: Omit<Parameters<RequestPixKey['execute']>[0], 'now'>,
  ): Promise<WeddingPixKeyRequestedResponse> {
    try {
      const requested = await this.requestPixKey.execute({ ...input, now: new Date() });
      return { ...requested, confirmExpiresAt: requested.confirmExpiresAt.toISOString() };
    } catch (error) {
      throw toHttpError(error);
    }
  }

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
