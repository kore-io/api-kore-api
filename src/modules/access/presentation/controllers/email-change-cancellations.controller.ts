import { Body, Controller, HttpCode, HttpStatus, Ip, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CancelEmailChange } from '@/modules/access/application/account/cancel-email-change.use-case';
import {
  EmailChangeCancelUnavailableErrorBody,
  EmailChangeLinkExpiredErrorBody,
  EmailChangeLinkUsedErrorBody,
} from '@/modules/access/presentation/dto/email-change-error.dto';
import {
  CancelEmailChangeBody,
  EmailChangeCanceledResponse,
} from '@/modules/access/presentation/dto/email-change.dto';
import { toHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { OriginNotAllowedErrorBody } from '@/shared/http/api-error.dto';
import { Public } from '@/shared/http/public.decorator';

/** O Cancelar da troca do e-mail, pelo aviso ao endereço antigo, sem login (Conta RN03). */
@ApiTags('me')
@Controller('email-change-cancellations')
@Public()
export class EmailChangeCancellationsController {
  constructor(private readonly cancelChange: CancelEmailChange) {}

  /**
   * Só o `POST` gasta o token. 410 para o link vencido ou desconhecido, 409 para
   * o já usado; 20 falhas por minuto por IP.
   */
  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ validated: true }),
    OriginNotAllowedErrorBody,
    EmailChangeLinkExpiredErrorBody,
    EmailChangeLinkUsedErrorBody,
    EmailChangeCancelUnavailableErrorBody,
  )
  async cancel(
    @Body() body: CancelEmailChangeBody,
    @Ip() ip: string,
  ): Promise<EmailChangeCanceledResponse> {
    try {
      return await this.cancelChange.execute({ token: body.token, ip, now: new Date() });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
