import { AccountDeletionScheduledErrorBody } from '@/modules/access/presentation/dto/account-deletion-error.dto';
import { FrozenDuringAccountDeletion } from '@/modules/access/presentation/http/decorators/frozen-during-account-deletion.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { TaxIdRateLimitGuard } from '@/shared/rate-limit/user-rate-limit.guard';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ProfileNotOwnedErrorBody,
  ReauthRequiredErrorBody,
  RecentAccessChangeErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { PixKeyNotFoundError } from '@/modules/referral/domain/referral.errors';
import { PayoutDataUseCases } from '@/modules/referral/application/payout-data.use-cases';
import {
  ConfirmPixKeyBody,
  PixKeyChangePendingErrorBody,
  PixKeyConfirmedResponse,
  PixKeyLinkExpiredErrorBody,
  PixKeyNotFoundErrorBody,
  PixKeyRequestedResponse,
  PixKeysResponse,
  RequestPixKeyBody,
  SetTaxIdBody,
  TaxIdInUseErrorBody,
  TaxIdLockedErrorBody,
  TaxIdResponse,
} from '@/modules/referral/presentation/dto/payout-data.dto';
import { toReferralHttpError } from '@/modules/referral/presentation/errors/referral-http-errors';

const iso = (date: Date | null) => date?.toISOString() ?? null;

/** Dados para receber (Repasse e Dados para receber RN02 e RN03; decisão 244). */
@ApiTags('referral')
@Controller('me/referrer')
export class PayoutDataController {
  constructor(private readonly payoutData: PayoutDataUseCases) {}

  /** RN02: o CPF ou CNPJ, uma vez só; depois, só o Admin corrige. */
  @Put('tax-id')
  @UseGuards(TaxIdRateLimitGuard)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ProfileNotOwnedErrorBody,
    TaxIdLockedErrorBody,
    TaxIdInUseErrorBody,
  )
  async setTaxId(
    @CurrentSession() session: AuthenticatedSession,
    @Body() body: SetTaxIdBody,
  ): Promise<TaxIdResponse> {
    try {
      return await this.payoutData.setTaxId({
        userId: session.userId,
        type: body.taxIdType,
        taxId: body.taxId,
      });
    } catch (error) {
      throw toReferralHttpError(error);
    }
  }

  /** RN03 e RN09: a chave vigente, a troca em espera e o histórico, mascarados. */
  @Get('pix-keys')
  @ApiErrorResponses(...commonErrors({ session: true }), ProfileNotOwnedErrorBody)
  async listPixKeys(): Promise<PixKeysResponse> {
    try {
      const rows = await this.payoutData.listPixKeys({ now: new Date() });
      return {
        items: rows.map(({ activationCause, ...row }) => ({
          ...row,
          cause:
            activationCause === 'email_change' && row.status.startsWith('pending')
              ? 'email_change'
              : null,
          createdAt: row.createdAt.toISOString(),
          confirmExpiresAt: iso(row.confirmExpiresAt),
          confirmedAt: iso(row.confirmedAt),
          activeFrom: iso(row.activeFrom),
          replacedAt: iso(row.replacedAt),
          canceledAt: iso(row.canceledAt),
        })),
      };
    } catch (error) {
      throw toReferralHttpError(error);
    }
  }

  /** RN03: cadastrar a primeira chave ou pedir a troca; o link vai por e-mail. */
  @Post('pix-keys')
  @FrozenDuringAccountDeletion()
  @HttpCode(HttpStatus.CREATED)
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    ProfileNotOwnedErrorBody,
    ReauthRequiredErrorBody,
    PixKeyChangePendingErrorBody,
    // Decisão 253(2): 48 h depois da troca do e-mail de acesso, com o availableAt.
    RecentAccessChangeErrorBody,
  )
  async requestPixKey(
    @CurrentSession() session: AuthenticatedSession,
    @Body() body: RequestPixKeyBody,
  ): Promise<PixKeyRequestedResponse> {
    try {
      const requested = await this.payoutData.requestPixKey({
        session,
        type: body.keyType,
        key: body.key,
        now: new Date(),
      });
      return { ...requested, confirmExpiresAt: requested.confirmExpiresAt.toISOString() };
    } catch (error) {
      throw toReferralHttpError(error);
    }
  }

  /** RN03: a confirmação pelo token do e-mail; a primeira vale na hora, a troca em 48 h. */
  @Post('pix-keys/confirm')
  @FrozenDuringAccountDeletion()
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    ProfileNotOwnedErrorBody,
    PixKeyNotFoundErrorBody,
    PixKeyLinkExpiredErrorBody,
  )
  async confirmPixKey(
    @CurrentSession() session: AuthenticatedSession,
    @Body() body: ConfirmPixKeyBody,
  ): Promise<PixKeyConfirmedResponse> {
    try {
      const confirmed = await this.payoutData.confirmPixKey({
        userId: session.userId,
        token: body.token,
        now: new Date(),
      });
      return { ...confirmed, activeFrom: confirmed.activeFrom.toISOString() };
    } catch (error) {
      throw toReferralHttpError(error);
    }
  }

  /** RN03: Cancelar troca enquanto ela não vale (ou o cadastro que esperava a confirmação). */
  @Delete('pix-keys/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ProfileNotOwnedErrorBody,
    ReauthRequiredErrorBody,
    PixKeyNotFoundErrorBody,
  )
  async cancelPixKey(
    @CurrentSession() session: AuthenticatedSession,
    @Param(
      'id',
      new ParseUUIDPipe({ exceptionFactory: () => toReferralHttpError(new PixKeyNotFoundError()) }),
    )
    id: string,
  ): Promise<void> {
    try {
      await this.payoutData.cancelPixKey({ session, id, now: new Date() });
    } catch (error) {
      throw toReferralHttpError(error);
    }
  }
}
