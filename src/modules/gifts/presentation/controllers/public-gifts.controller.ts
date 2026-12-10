import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiHeader, ApiTags } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import { GIFT_CLOCK, type GiftClock } from '@/modules/gifts/application/ports/gift-clock.port';
import { DeclareGift } from '@/modules/gifts/application/public/declare-gift.use-case';
import {
  DeclareGiftBody,
  GiftDeclarationResponse,
} from '@/modules/gifts/presentation/dto/gift-declaration.dto';
import { toSiteWriteError } from '@/modules/gifts/presentation/errors/gift-site-write-errors';
import { idempotencyKeyOf } from '@/modules/gifts/presentation/http/idempotency-key';
import {
  IdempotencyKeyRequiredErrorBody,
  IdempotencyKeyReusedErrorBody,
} from '@/modules/billing/presentation/dto/billing-error.dto';
import { SiteExpiredConflictErrorBody } from '@/modules/rsvp/presentation/dto/deliveries.dto';
import {
  PartySessionInvalidErrorBody,
  PreviewReadOnlyErrorBody,
} from '@/modules/rsvp/presentation/dto/rsvp.dto';
import type { Request, Response } from 'express';
import { clearPartyCookie } from '@/modules/site/presentation/http/cookies/party-cookie';
import {
  SiteDraftErrorBody,
  SiteExpiredErrorBody,
  SiteNotFoundErrorBody,
  SiteUnavailableErrorBody,
} from '@/modules/site/presentation/dto/site-error.dto';
import { toHttpError as toSiteHttpError } from '@/modules/site/presentation/errors/site-http-errors';
import { GetPublicGifts } from '@/modules/gifts/application/public/get-public-gifts.use-case';
import {
  GiftNotFoundErrorBody,
  PixKeyUnavailableErrorBody,
  SectionUnavailableErrorBody,
} from '@/modules/gifts/presentation/dto/gifts-error.dto';
import {
  GiftPixCodeQuery,
  GiftPixCodeResponse,
  PublicGiftListResponse,
} from '@/modules/gifts/presentation/dto/public-gift.dto';
import { GetGiftPixCode } from '@/modules/gifts/application/public/get-gift-pix-code.use-case';
import { GiftNotFoundError } from '@/modules/gifts/domain/gifts.errors';
import { PixCodeRateLimitGuard } from '@/shared/rate-limit/pix-code-rate-limit.guard';
import { toHttpError } from '@/modules/gifts/presentation/errors/gifts-http-errors';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { Public } from '@/shared/http/public.decorator';
import { SiteRoute } from '@/shared/http/site-route.decorator';
import { rateLimitIp } from '@/shared/rate-limit/rate-limit-ip';

/** Conferido depois dos cabeçalhos, para o 404 sair com eles como os outros. */
function requireGiftId({ giftId }: { giftId: string }): void {
  if (!isUUID(giftId)) throw toHttpError(new GiftNotFoundError());
}

/** Os presentes no site do casal (F7; Presentes no site e Código Pix). */
@ApiTags('sites')
@Controller('sites/:slug/gifts')
@SiteRoute()
@Public()
export class PublicGiftsController {
  constructor(
    private readonly getPublicGifts: GetPublicGifts,
    private readonly getGiftPixCode: GetGiftPixCode,
    private readonly declareGift: DeclareGift,
    @Inject(GIFT_CLOCK) private readonly clock: GiftClock,
  ) {}

  /** A lista do site, só com os presentes na lista; sem a chave e sem o titular (RN09). */
  @Get()
  @ApiErrorResponses(
    ...commonErrors({}),
    SiteNotFoundErrorBody,
    SiteDraftErrorBody,
    SectionUnavailableErrorBody,
    SiteExpiredErrorBody,
    SiteUnavailableErrorBody,
  )
  async list(
    @Param('slug') slug: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PublicGiftListResponse> {
    // Os cabeçalhos valem também para os erros.
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    try {
      const gifts = await this.getPublicGifts.execute({
        slug: slug.toLowerCase(),
        cookies: (request.cookies ?? {}) as Record<string, string | undefined>,
        ip: rateLimitIp(request),
        now: this.clock.now(),
      });
      if (gifts.staleCookie) clearPartyCookie({ response, name: gifts.staleCookie });
      return PublicGiftListResponse.from({ gifts });
    } catch (error) {
      throw toHttpError(toSiteHttpError(error));
    }
  }

  /**
   * O copia e cola e o QR de um presente, com o valor (RN06 a RN09). Limite de 30
   * por minuto por IP, contando também as recusas (RN08).
   */
  @Get(':giftId/pix-code')
  @UseGuards(PixCodeRateLimitGuard)
  @ApiErrorResponses(
    ...commonErrors({ validated: true }),
    SiteNotFoundErrorBody,
    GiftNotFoundErrorBody,
    PixKeyUnavailableErrorBody,
  )
  async pixCode(
    @Param('slug') slug: string,
    @Param('giftId') giftId: string,
    @Query() query: GiftPixCodeQuery,
    @Res({ passthrough: true }) response: Response,
  ): Promise<GiftPixCodeResponse> {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    requireGiftId({ giftId });
    try {
      return await this.getGiftPixCode.execute({
        slug: slug.toLowerCase(),
        giftId,
        requestedAmount: query.amountCents,
        now: this.clock.now(),
      });
    } catch (error) {
      throw toHttpError(toSiteHttpError(error));
    }
  }

  /**
   * "Já fiz o Pix" (Presentes informados RN01 a RN04): só o grupo identificado;
   * a repetição do mesmo envio devolve o aviso original.
   */
  @Post(':giftId/declarations')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'UUID.' })
  @ApiCreatedResponse({ type: GiftDeclarationResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, write: true }),
    IdempotencyKeyRequiredErrorBody,
    PartySessionInvalidErrorBody,
    PreviewReadOnlyErrorBody,
    SiteNotFoundErrorBody,
    GiftNotFoundErrorBody,
    SiteExpiredConflictErrorBody,
    PixKeyUnavailableErrorBody,
    IdempotencyKeyReusedErrorBody,
    SiteUnavailableErrorBody,
  )
  async declare(
    @Param('slug') slug: string,
    @Param('giftId') giftId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: DeclareGiftBody,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<GiftDeclarationResponse> {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    requireGiftId({ giftId });
    const key = idempotencyKeyOf({ value: idempotencyKey });
    try {
      const declaration = await this.declareGift.execute({
        slug: slug.toLowerCase(),
        cookies: (request.cookies ?? {}) as Record<string, string | undefined>,
        giftId: giftId.toLowerCase(),
        idempotencyKey: key,
        signedByGuestId: body.signedByGuestId.toLowerCase(),
        amountCents: body.amountCents,
        message: body.message,
        ip: request.ip ?? null,
        now: this.clock.now(),
      });
      return GiftDeclarationResponse.from({ declaration });
    } catch (error) {
      throw toSiteWriteError(error);
    }
  }
}
