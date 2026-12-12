import { AccountDeletionScheduledErrorBody } from '@/modules/access/presentation/dto/account-deletion-error.dto';
import { FrozenDuringAccountDeletion } from '@/modules/access/presentation/http/decorators/frozen-during-account-deletion.decorator';
import { Body, Controller, HttpCode, HttpStatus, Ip, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ConfirmEmailChange } from '@/modules/access/application/account/confirm-email-change.use-case';
import { RequestEmailChange } from '@/modules/access/application/account/request-email-change.use-case';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ChallengeExpiredErrorBody,
  ChallengeLockedErrorBody,
  ReauthRequiredErrorBody,
  TooManyCodeRequestsErrorBody,
  TooSoonErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import {
  EmailChangeNotAllowedErrorBody,
  EmailChangeTooSoonErrorBody,
  WrongEmailChangeCodeErrorBody,
} from '@/modules/access/presentation/dto/email-change-error.dto';
import {
  ConfirmEmailChangeBody,
  EmailChangedResponse,
  EmailChangeRequestedResponse,
  RequestEmailChangeBody,
} from '@/modules/access/presentation/dto/email-change.dto';
import { toHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { OwnTransactions } from '@/modules/access/presentation/http/decorators/own-transactions.decorator';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { AuthRateLimit } from '@/shared/rate-limit/rate-limits';

/** Trocar o próprio e-mail (Conta RN01 a RN06). */
@ApiTags('me')
@Controller('me/email-change')
export class MeEmailChangeController {
  constructor(
    private readonly requestChange: RequestEmailChange,
    private readonly confirmChange: ConfirmEmailChange,
  ) {}

  /**
   * Pede o código no endereço novo, com login recente. A resposta é a mesma se o
   * endereço já for de outra conta.
   */
  @Post()
  @FrozenDuringAccountDeletion()
  @HttpCode(HttpStatus.ACCEPTED)
  @OwnTransactions()
  @AuthRateLimit()
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    ReauthRequiredErrorBody,
    EmailChangeNotAllowedErrorBody,
    EmailChangeTooSoonErrorBody,
    TooSoonErrorBody,
    TooManyCodeRequestsErrorBody,
  )
  async request(
    @CurrentSession() session: AuthenticatedSession,
    @Body() body: RequestEmailChangeBody,
  ): Promise<EmailChangeRequestedResponse> {
    try {
      const requested = await this.requestChange.execute({
        session,
        newEmail: body.email,
        now: new Date(),
      });
      return {
        expiresAt: requested.expiresAt.toISOString(),
        resendAvailableAt: requested.resendAvailableAt.toISOString(),
      };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Confirma o código: a troca vale, e as outras sessões caem. */
  @Post('confirm')
  @FrozenDuringAccountDeletion()
  @HttpCode(HttpStatus.OK)
  @OwnTransactions()
  @AuthRateLimit()
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    EmailChangeNotAllowedErrorBody,
    EmailChangeTooSoonErrorBody,
    WrongEmailChangeCodeErrorBody,
    ChallengeExpiredErrorBody,
    ChallengeLockedErrorBody,
  )
  async confirm(
    @CurrentSession() session: AuthenticatedSession,
    @Body() body: ConfirmEmailChangeBody,
    @Ip() ip: string,
  ): Promise<EmailChangedResponse> {
    try {
      return await this.confirmChange.execute({ session, code: body.code, ip, now: new Date() });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
