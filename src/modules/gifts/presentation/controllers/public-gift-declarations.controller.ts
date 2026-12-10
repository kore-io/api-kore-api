import { Controller, Delete, HttpCode, HttpStatus, Inject, Param, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import type { Request, Response } from 'express';
import { GIFT_CLOCK, type GiftClock } from '@/modules/gifts/application/ports/gift-clock.port';
import { WithdrawDeclaration } from '@/modules/gifts/application/public/withdraw-declaration.use-case';
import { DeclarationNotFoundError } from '@/modules/gifts/domain/gifts.errors';
import {
  DeclarationNotFoundErrorBody,
  PixKeyUnavailableErrorBody,
} from '@/modules/gifts/presentation/dto/gifts-error.dto';
import { toSiteWriteError } from '@/modules/gifts/presentation/errors/gift-site-write-errors';
import { toHttpError } from '@/modules/gifts/presentation/errors/gifts-http-errors';
import { SiteExpiredConflictErrorBody } from '@/modules/rsvp/presentation/dto/deliveries.dto';
import {
  PartySessionInvalidErrorBody,
  PreviewReadOnlyErrorBody,
} from '@/modules/rsvp/presentation/dto/rsvp.dto';
import {
  SiteNotFoundErrorBody,
  SiteUnavailableErrorBody,
} from '@/modules/site/presentation/dto/site-error.dto';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { Public } from '@/shared/http/public.decorator';
import { SiteRoute } from '@/shared/http/site-route.decorator';
import { rateLimitIp } from '@/shared/rate-limit/rate-limit-ip';

/** O Desfazer de um presente informado, no site do casal (F7). */
@ApiTags('sites')
@Controller('sites/:slug/gift-declarations')
@SiteRoute()
@Public()
export class PublicGiftDeclarationsController {
  constructor(
    private readonly withdrawDeclaration: WithdrawDeclaration,
    @Inject(GIFT_CLOCK) private readonly clock: GiftClock,
  ) {}

  /** Desfaz o aviso do próprio grupo, enquanto o presente está na lista (RN05). */
  @Delete(':declarationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ write: true }),
    PartySessionInvalidErrorBody,
    PreviewReadOnlyErrorBody,
    SiteNotFoundErrorBody,
    DeclarationNotFoundErrorBody,
    SiteExpiredConflictErrorBody,
    PixKeyUnavailableErrorBody,
    SiteUnavailableErrorBody,
  )
  async withdraw(
    @Param('slug') slug: string,
    @Param('declarationId') declarationId: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (!isUUID(declarationId)) throw toHttpError(new DeclarationNotFoundError());
    try {
      await this.withdrawDeclaration.execute({
        slug: slug.toLowerCase(),
        cookies: (request.cookies ?? {}) as Record<string, string | undefined>,
        declarationId: declarationId.toLowerCase(),
        ip: rateLimitIp(request),
        now: this.clock.now(),
      });
    } catch (error) {
      throw toSiteWriteError(error);
    }
  }
}
