import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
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
import { SectionUnavailableErrorBody } from '@/modules/gifts/presentation/dto/gifts-error.dto';
import { PublicGiftListResponse } from '@/modules/gifts/presentation/dto/public-gift.dto';
import { toHttpError } from '@/modules/gifts/presentation/errors/gifts-http-errors';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { Public } from '@/shared/http/public.decorator';
import { SiteRoute } from '@/shared/http/site-route.decorator';

/** Os presentes no site do casal (F7; Presentes no site e Código Pix). */
@ApiTags('sites')
@Controller('sites/:slug/gifts')
@SiteRoute()
@Public()
export class PublicGiftsController {
  constructor(private readonly getPublicGifts: GetPublicGifts) {}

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
        ip: request.ip ?? 'unknown',
        now: new Date(),
      });
      if (gifts.staleCookie) clearPartyCookie({ response, name: gifts.staleCookie });
      return PublicGiftListResponse.from({ gifts });
    } catch (error) {
      throw toHttpError(toSiteHttpError(error));
    }
  }
}
