import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { validationError } from '@/shared/http/validation-errors';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  ReauthRequiredErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { OwnTransactions } from '@/modules/access/presentation/http/decorators/own-transactions.decorator';
import { TaxIdInUseErrorBody } from '@/modules/referral/presentation/dto/payout-data.dto';
import { ReferrerAdminActions } from '@/modules/backoffice/application/referrer-admin.use-cases';
import type { StaffMember } from '@/modules/backoffice/domain/staff';
import {
  AdjustmentBody,
  AdjustmentResponse,
  CommissionBlockResponse,
  CommissionUnblockResponse,
  ChangeReferrerAccessEmailBody,
  ClosingPixKeyBody,
  ClosingPixKeyResponse,
  CorrectTaxIdBody,
  CorrectTaxIdResponse,
  ReferrerBlockResponse,
  ReferrerUnblockResponse,
} from '@/modules/backoffice/presentation/dto/admin-referrers.dto';
import { SetClosingPixKey } from '@/modules/backoffice/application/set-closing-pix-key.use-case';
import { ChangeReferrerAccessEmail } from '@/modules/backoffice/application/change-referrer-access-email.use-case';
import {
  AccessEmailChangedResponse,
  AccessEmailUnlockedResponse,
  AdminReasonBody,
} from '@/modules/backoffice/presentation/dto/admin-weddings.dto';
import {
  AccessChangeRateLimitedErrorBody,
  AccessEmailChangeTooSoonErrorBody,
  AccessEmailLockedErrorBody,
  ChecksFailedErrorBody,
  ChecksRequiredErrorBody,
  ClosingPayoutOpenErrorBody,
  EmailInUseErrorBody,
  NotClosingErrorBody,
  NotLockedErrorBody,
  UnlockTooSoonErrorBody,
  AlreadyBlockedErrorBody,
  CommissionNotBlockableErrorBody,
  CommissionNotFoundErrorBody,
  NotBlockedErrorBody,
  ReferrerNotFoundErrorBody,
  StaffOnlyErrorBody,
} from '@/modules/backoffice/presentation/dto/backoffice-error.dto';
import { toHttpError } from '@/modules/backoffice/presentation/errors/backoffice-http-errors';
import {
  CurrentStaff,
  StaffGuard,
  StaffRoles,
} from '@/modules/backoffice/presentation/http/guards/staff.guard';

const idPipe = new ParseUUIDPipe({
  exceptionFactory: () =>
    validationError({ errors: [{ path: 'id', code: 'IS_UUID', params: {} }] }),
});

/** As ações do Admin na cerimonialista (Backoffice - cobrança RN08). */
@ApiTags('admin')
@Controller('admin')
@UseGuards(StaffGuard)
@StaffRoles('admin')
export class AdminReferrersController {
  constructor(
    private readonly actions: ReferrerAdminActions,
    private readonly accessEmail: ChangeReferrerAccessEmail,
    private readonly closingPixKey: SetClosingPixKey,
  ) {}

  /** Trocar o e-mail de quem não consegue entrar (Conta RN07): Admin e suporte. */
  @Put('referrers/:id/access-email')
  @OwnTransactions()
  @StaffRoles('admin', 'support')
  @ApiOkResponse({ type: AccessEmailChangedResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    AccessEmailChangeTooSoonErrorBody,
    ReferrerNotFoundErrorBody,
    ChecksRequiredErrorBody,
    ChecksFailedErrorBody,
    EmailInUseErrorBody,
    AccessEmailLockedErrorBody,
    AccessChangeRateLimitedErrorBody,
  )
  async changeAccessEmail(
    @CurrentStaff() staff: StaffMember,
    @Param('id', idPipe) referrerId: string,
    @Body() body: ChangeReferrerAccessEmailBody,
    @Ip() ip: string,
  ): Promise<AccessEmailChangedResponse> {
    try {
      await this.accessEmail.execute({
        staff,
        referrerId,
        newEmail: body.newEmail,
        taxId: body.taxId,
        reason: body.reason,
        ip,
        now: new Date(),
      });
      return { status: 'changed' };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Liberar a trava das conferências erradas desta pessoa indicadora: só o Admin. */
  @Post('referrers/:id/access-email-unlock')
  @OwnTransactions()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AccessEmailUnlockedResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReferrerNotFoundErrorBody,
    NotLockedErrorBody,
    UnlockTooSoonErrorBody,
  )
  async unlockAccessEmail(
    @CurrentStaff() staff: StaffMember,
    @Param('id', idPipe) referrerId: string,
    @Body() body: AdminReasonBody,
    @Ip() ip: string,
  ): Promise<AccessEmailUnlockedResponse> {
    try {
      await this.accessEmail.unlock({
        staff,
        referrerId,
        reason: body.reason,
        ip,
        now: new Date(),
      });
      return { status: 'unlocked' };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Bloquear a cerimonialista (decisão 68; 230 D15), com motivo. */
  @Post('referrers/:id/block')
  @OwnTransactions()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReferrerBlockResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReferrerNotFoundErrorBody,
    AlreadyBlockedErrorBody,
  )
  async block(
    @CurrentStaff() staff: StaffMember,
    @Param('id', idPipe) referrerId: string,
    @Body() body: AdminReasonBody,
  ): Promise<ReferrerBlockResponse> {
    try {
      const { heldPayoutIds } = await this.actions.blockReferrer({
        referrerId,
        adminUserId: staff.userId,
        reason: body.reason,
        now: new Date(),
      });
      return { status: 'blocked', heldPayoutIds };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Desbloquear: as comissões bloqueadas continuam bloqueadas. */
  @Post('referrers/:id/unblock')
  @OwnTransactions()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReferrerUnblockResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReferrerNotFoundErrorBody,
    NotBlockedErrorBody,
  )
  async unblock(
    @CurrentStaff() staff: StaffMember,
    @Param('id', idPipe) referrerId: string,
    @Body() body: AdminReasonBody,
  ): Promise<ReferrerUnblockResponse> {
    try {
      await this.actions.unblockReferrer({
        referrerId,
        adminUserId: staff.userId,
        reason: body.reason,
        now: new Date(),
      });
      return { status: 'active' };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Corrigir CPF ou CNPJ (decisão 74): sessão recente; 409 TAX_ID_IN_USE. */
  @Put('referrers/:id/document')
  @OwnTransactions()
  @ApiOkResponse({ type: CorrectTaxIdResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    ReferrerNotFoundErrorBody,
    TaxIdInUseErrorBody,
  )
  async correctTaxId(
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', idPipe) referrerId: string,
    @Body() body: CorrectTaxIdBody,
  ): Promise<CorrectTaxIdResponse> {
    try {
      return await this.actions.correctTaxId({
        session,
        referrerId,
        type: body.taxIdType,
        taxId: body.taxId,
        reason: body.reason,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /**
   * Cadastrar a chave do saldo guardado de quem saiu (Conta RN15; 484(4)): o Admin confere o
   * CPF ou CNPJ informado com o do cadastro; a rotina cria o repasse de encerramento.
   */
  @Post('referrers/:id/closing-pix-key')
  @OwnTransactions()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: ClosingPixKeyResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    ReferrerNotFoundErrorBody,
    NotClosingErrorBody,
    ClosingPayoutOpenErrorBody,
    ChecksRequiredErrorBody,
    ChecksFailedErrorBody,
  )
  async setClosingPixKey(
    @CurrentStaff() staff: StaffMember,
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', idPipe) referrerId: string,
    @Body() body: ClosingPixKeyBody,
  ): Promise<ClosingPixKeyResponse> {
    try {
      const now = new Date();
      requireRecentSession({ session, now });
      return await this.closingPixKey.execute({
        adminUserId: staff.userId,
        referrerId,
        keyType: body.keyType,
        key: body.key,
        taxId: body.taxId,
        reason: body.reason,
        now,
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Ajustar a comissão: o positivo pede sessão recente; acima de R$ 500,00 abre o alerta. */
  @Post('referrers/:id/adjustments')
  @OwnTransactions()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: AdjustmentResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    ReferrerNotFoundErrorBody,
  )
  async adjust(
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', idPipe) referrerId: string,
    @Body() body: AdjustmentBody,
  ): Promise<AdjustmentResponse> {
    try {
      const { adjustmentId } = await this.actions.adjust({
        session,
        referrerId,
        amountCents: body.amountCents,
        reason: body.reason,
        now: new Date(),
      });
      return { id: adjustmentId };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Bloquear a comissão (B10-4): dentro de um repasse pedido, ele fica retido. */
  @Post('commissions/:id/block')
  @OwnTransactions()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: CommissionBlockResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    CommissionNotFoundErrorBody,
    CommissionNotBlockableErrorBody,
  )
  async blockCommission(
    @CurrentStaff() staff: StaffMember,
    @Param('id', idPipe) commissionId: string,
    @Body() body: AdminReasonBody,
  ): Promise<CommissionBlockResponse> {
    try {
      const { heldPayoutId } = await this.actions.blockCommission({
        commissionId,
        adminUserId: staff.userId,
        reason: body.reason,
        now: new Date(),
      });
      return { status: 'blocked', heldPayoutId };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Desbloquear a comissão: sessão recente; volta ao prazo de liberação. */
  @Post('commissions/:id/unblock')
  @OwnTransactions()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: CommissionUnblockResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    CommissionNotFoundErrorBody,
    CommissionNotBlockableErrorBody,
  )
  async unblockCommission(
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', idPipe) commissionId: string,
    @Body() body: AdminReasonBody,
  ): Promise<CommissionUnblockResponse> {
    try {
      return await this.actions.unblockCommission({
        session,
        commissionId,
        reason: body.reason,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
