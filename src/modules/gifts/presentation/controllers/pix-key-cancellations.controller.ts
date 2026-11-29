import { Body, Controller, HttpCode, HttpStatus, Ip, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CancelPixKeyByLink } from '@/modules/gifts/application/pix-key/cancel-pix-key-by-link.use-case';
import { WeddingPixKeyNotFoundErrorBody } from '@/modules/gifts/presentation/dto/gifts-error.dto';
import {
  CancelPixKeyByLinkBody,
  PixKeyCanceledByLinkResponse,
} from '@/modules/gifts/presentation/dto/pix-key.dto';
import { toHttpError } from '@/modules/gifts/presentation/errors/gifts-http-errors';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { OriginNotAllowedErrorBody } from '@/shared/http/api-error.dto';
import { Public } from '@/shared/http/public.decorator';

/** O cancelar a chave Pix do casal pelo e-mail, sem login (Chave Pix do casal RN10). */
@ApiTags('gifts')
@Controller('pix-key-cancellations')
@Public()
export class PixKeyCancellationsController {
  constructor(private readonly cancelByLink: CancelPixKeyByLink) {}

  /**
   * Só o `POST` gasta o token. 404 para o link que não vale, já usado ou sem
   * pedido em andamento; 20 falhas por minuto por IP.
   */
  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ validated: true }),
    OriginNotAllowedErrorBody,
    WeddingPixKeyNotFoundErrorBody,
  )
  async cancel(
    @Body() body: CancelPixKeyByLinkBody,
    @Ip() ip: string,
  ): Promise<PixKeyCanceledByLinkResponse> {
    try {
      await this.cancelByLink.execute({ token: body.token, ip, now: new Date() });
      return { canceled: true };
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
