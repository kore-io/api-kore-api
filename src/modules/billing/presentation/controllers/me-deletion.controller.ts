import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  AccountDeletionNotAllowedErrorBody,
  AccountDeletionScheduledErrorBody,
  EmailConfirmationMismatchErrorBody,
  InvalidSuccessorErrorBody,
  NoAccountDeletionErrorBody,
} from '@/modules/access/presentation/dto/account-deletion-error.dto';
import {
  ReauthRequiredErrorBody,
  RecentAccessChangeErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { SnapshotRead } from '@/modules/access/presentation/http/decorators/snapshot-read.decorator';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { OwnTransactions } from '@/modules/access/presentation/http/decorators/own-transactions.decorator';
import { CancelAccountDeletion } from '@/modules/billing/application/account-deletion/cancel-account-deletion.use-case';
import { GetAccountDeletionPreview } from '@/modules/billing/application/account-deletion/get-account-deletion-preview.use-case';
import { RequestAccountDeletion } from '@/modules/billing/application/account-deletion/request-account-deletion.use-case';
import {
  AccountDeletionBody,
  AccountDeletionPreviewResponse,
  AccountDeletionRequestedResponse,
} from '@/modules/billing/presentation/dto/account-deletion.dto';
import { toHttpError } from '@/modules/billing/presentation/errors/billing-http-errors';

/**
 * Excluir a própria conta (Conta RN08 e RN09): a prévia, o pedido, com 7 dias
 * para desistir, e o cancelar. Admin e suporte ficam fora (RN17).
 */
@ApiTags('me')
@Controller('me')
export class MeDeletionController {
  constructor(
    private readonly preview: GetAccountDeletionPreview,
    private readonly requestDeletion: RequestAccountDeletion,
    private readonly cancelDeletion: CancelAccountDeletion,
  ) {}

  /** O que sai, o que fica e as travas, com as datas, antes de confirmar. */
  @Get('deletion-preview')
  @SnapshotRead()
  @ApiOkResponse({ type: AccountDeletionPreviewResponse })
  @ApiErrorResponses(...commonErrors({ session: true }), AccountDeletionNotAllowedErrorBody)
  async getPreview(
    @CurrentSession() session: AuthenticatedSession,
  ): Promise<AccountDeletionPreviewResponse> {
    try {
      const preview = await this.preview.execute({ session, now: new Date() });
      return AccountDeletionPreviewResponse.from({ preview });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Pede a exclusão: login recente e o e-mail da conta digitado. */
  @Post('deletion')
  @OwnTransactions()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AccountDeletionRequestedResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ReauthRequiredErrorBody,
    EmailConfirmationMismatchErrorBody,
    AccountDeletionNotAllowedErrorBody,
    AccountDeletionScheduledErrorBody,
    RecentAccessChangeErrorBody,
    InvalidSuccessorErrorBody,
  )
  async request(
    @CurrentSession() session: AuthenticatedSession,
    @Body() body: AccountDeletionBody,
  ): Promise<AccountDeletionRequestedResponse> {
    try {
      const requested = await this.requestDeletion.execute({
        session,
        email: body.email,
        successorUserId: body.successorUserId ?? null,
        now: new Date(),
      });
      return { accessEndsAt: requested.accessEndsAt.toISOString() };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Desiste: só o botão, com login recente; entrar de novo não cancela. */
  @Post('deletion/cancel')
  @OwnTransactions()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ReauthRequiredErrorBody,
    NoAccountDeletionErrorBody,
  )
  async cancel(@CurrentSession() session: AuthenticatedSession): Promise<void> {
    try {
      await this.cancelDeletion.execute({ session, now: new Date() });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
