import { validationError } from '@/shared/http/validation-errors';
import {
  CommissionNotBlockableError,
  CommissionNotFoundError,
  InvalidReferrerTaxIdError,
  ReferrerAlreadyBlockedError,
  ReferrerAccountClosedError,
  ReferrerNotBlockedError,
  ReferrerNotFoundError,
  ReferrerTaxIdInUseError,
  ClosingPayoutOpenError,
  NotClosingError,
} from '@/modules/backoffice/domain/referrer-admin';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  NoOwnerError,
  SupportSessionNotFoundError,
  AccessChangeRateLimitedError,
  AccessEmailLockedError,
  AdminOnlyError,
  ChecksFailedError,
  ChecksRequiredError,
  EmailInUseError,
  NotAnOwnerError,
  NotLockedError,
  ReferrerAccessChangeNotAllowedError,
  UnlockTooSoonError,
  GuestNotFoundForErasureError,
  AlreadyPaidError,
  ReassignPaymentPendingError,
  ReferrerNotActiveError,
  SelfReferralError,
  AlertAlreadyResolvedError,
  AlertNotFoundError,
  AdminWeddingNotFoundError,
  IntegrationNotConfiguredError,
  InvalidReferralSettingsError,
  AlreadyBlockedError,
  NotBlockedError,
  NotAnOrganizationMemberError,
  OrganizationHasOwnerError,
  OrganizationNotFoundError,
} from '@/modules/backoffice/domain/backoffice.errors';

import {
  PayoutAmountMismatchError,
  PayoutBelowMinimumError,
  PayoutHasHeldCommissionError,
  PayoutNotFailedError,
  PayoutNotFoundError,
  PayoutPaymentsDisabledError,
  PayoutPixKeyChangePendingError,
  PayoutReferrerBlockedError,
  PayoutStatusConflictError,
  PayoutStillHeldError,
} from '@/modules/billing/domain/payout.errors';
import { GatewayUnavailableError } from '@/modules/billing/application/ports/payment-gateway.port';
import { toHttpError as toBillingHttpError } from '@/modules/billing/presentation/errors/billing-http-errors';

/** Erros do Backoffice para HTTP. */
export function toHttpError(error: unknown): unknown {
  if (error instanceof OrganizationNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'ORGANIZATION_NOT_FOUND',
      message: 'Organization not found.',
    });
  if (error instanceof OrganizationHasOwnerError)
    return new ConflictException({
      statusCode: 409,
      error: 'ORGANIZATION_HAS_OWNER',
      message: 'The organization already has an owner.',
    });
  if (error instanceof NotAnOrganizationMemberError)
    return new UnprocessableEntityException({
      statusCode: 422,
      error: 'NOT_AN_ORGANIZATION_MEMBER',
      message: 'The user is not an active member of the organization.',
    });
  if (error instanceof AdminWeddingNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'WEDDING_NOT_FOUND',
      message: 'Wedding not found.',
    });
  if (error instanceof AlreadyBlockedError)
    return new ConflictException({
      statusCode: 409,
      error: 'ALREADY_BLOCKED',
      message: 'The wedding is already blocked.',
    });
  if (error instanceof NotBlockedError)
    return new ConflictException({
      statusCode: 409,
      error: 'NOT_BLOCKED',
      message: 'The wedding is not blocked.',
    });
  if (error instanceof AlertNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'ALERT_NOT_FOUND',
      message: 'Alert not found.',
    });
  if (error instanceof AlertAlreadyResolvedError)
    return new ConflictException({
      statusCode: 409,
      error: 'ALERT_ALREADY_RESOLVED',
      message: 'The alert is already resolved.',
    });
  if (error instanceof AlreadyPaidError)
    return new ConflictException({
      statusCode: 409,
      error: 'ALREADY_PAID',
      message: 'The publication was already paid.',
      paidAt: error.paidAt.toISOString(),
    });
  if (error instanceof ReassignPaymentPendingError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYMENT_PENDING',
      message: 'There is a pending payment quoted with the current referrer.',
    });
  if (error instanceof SelfReferralError)
    return new ConflictException({
      statusCode: 409,
      error: 'SELF_REFERRAL',
      message: 'The referrer is an owner of this wedding.',
    });
  if (error instanceof ReferrerNotActiveError)
    return new ConflictException({
      statusCode: 409,
      error: 'REFERRER_NOT_ACTIVE',
      message: 'The referrer is not active.',
    });
  if (error instanceof GuestNotFoundForErasureError)
    return new NotFoundException({
      statusCode: 404,
      error: 'GUEST_NOT_FOUND',
      message: 'Guest not found.',
    });
  if (error instanceof InvalidReferralSettingsError)
    return new UnprocessableEntityException({
      statusCode: 422,
      error: 'REFERRAL_SETTINGS_OUT_OF_RANGE',
      message: error.errors.map((field) => `${field.path}: ${field.code}`),
      errors: error.errors,
    });
  if (error instanceof IntegrationNotConfiguredError)
    return new ConflictException({
      statusCode: 409,
      error: 'INTEGRATION_NOT_CONFIGURED',
      message: 'This integration is not configured yet.',
    });
  if (error instanceof ChecksRequiredError)
    return new UnprocessableEntityException({
      statusCode: 422,
      error: 'CHECKS_REQUIRED',
      message: 'Confirm the three checks with the couple.',
    });
  if (error instanceof ChecksFailedError)
    return new UnprocessableEntityException({
      statusCode: 422,
      error: 'CHECKS_FAILED',
      message: 'The checks did not match.',
    });
  if (error instanceof EmailInUseError)
    return new ConflictException({
      statusCode: 409,
      error: 'EMAIL_IN_USE',
      message: 'This e-mail belongs to another Kore account.',
    });
  if (error instanceof AccessChangeRateLimitedError)
    return new HttpException(
      {
        statusCode: 429,
        error: 'RATE_LIMITED',
        message: 'Daily limit of access e-mail changes reached. Ask the Admin.',
        retryAt: error.retryAt.toISOString(),
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  if (error instanceof AccessEmailLockedError)
    return new ConflictException({
      statusCode: 409,
      error: 'ACCESS_EMAIL_LOCKED',
      message: 'Too many failed checks. Ask the Admin.',
      availableAt: error.availableAt.toISOString(),
    });
  // A 2ª troca em 7 dias tem código próprio, para a tela não confundir com quem
  // deixou de ser dona ou tem papel na plataforma (decisão 402(2)).
  if (error instanceof AdminOnlyError)
    return new ForbiddenException({
      statusCode: 403,
      error: 'ACCESS_EMAIL_CHANGE_TOO_SOON',
      message: 'Only the Admin can change this access e-mail again within 7 days.',
    });
  if (error instanceof NotAnOwnerError)
    return new ForbiddenException({
      statusCode: 403,
      error: 'ACTION_NOT_ALLOWED',
      message: 'Only an owner of the wedding can have the access e-mail changed.',
    });
  if (error instanceof ReferrerAccessChangeNotAllowedError)
    return new ForbiddenException({
      statusCode: 403,
      error: 'ACTION_NOT_ALLOWED',
      message: 'This account cannot have its access e-mail changed.',
    });
  if (error instanceof NotLockedError)
    return new ConflictException({
      statusCode: 409,
      error: 'NOT_LOCKED',
      message: 'The access e-mail change is not locked for this wedding.',
    });
  if (error instanceof UnlockTooSoonError)
    return new ConflictException({
      statusCode: 409,
      error: 'UNLOCK_TOO_SOON',
      message: 'The lock was already released in the last 24 hours.',
      availableAt: error.availableAt.toISOString(),
    });
  if (error instanceof NoOwnerError)
    return new ConflictException({
      statusCode: 409,
      error: 'NO_OWNER',
      message: 'The couple has not accepted the invitation yet.',
    });
  if (error instanceof SupportSessionNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'SUPPORT_SESSION_NOT_FOUND',
      message: 'Support session not found.',
    });
  if (error instanceof PayoutNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'PAYOUT_NOT_FOUND',
      message: 'Payout not found.',
    });
  if (error instanceof PayoutStatusConflictError && error.expected === 'requested')
    return error.status === 'held'
      ? new ConflictException({
          statusCode: 409,
          error: 'PAYOUT_HELD',
          message: 'The payout is held. Release or reject it.',
          status: error.status,
        })
      : new ConflictException({
          statusCode: 409,
          error: 'PAYOUT_NOT_REQUESTED',
          message: 'The payout is no longer requested.',
          status: error.status,
        });
  if (error instanceof PayoutNotFailedError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYOUT_NOT_FAILED',
      message: 'The payout has no open failure alert. Retry only a failed payout.',
    });
  // O gateway fora do ar (o Tentar de novo, decisão 355(1), não muda nada no repasse).
  if (error instanceof GatewayUnavailableError)
    return new HttpException(
      {
        statusCode: 503,
        error: 'GATEWAY_UNAVAILABLE',
        message: 'The payment gateway did not answer. Try again later.',
      },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  if (error instanceof PayoutStatusConflictError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYOUT_STATUS_CONFLICT',
      message: 'The payout is not in a state that allows this action.',
      status: error.status,
    });
  if (error instanceof PayoutPaymentsDisabledError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYOUTS_DISABLED',
      message: 'Payouts are disabled in this environment.',
    });
  if (error instanceof PayoutReferrerBlockedError)
    return new ConflictException({
      statusCode: 409,
      error: 'REFERRER_BLOCKED',
      message: 'The referrer is blocked.',
    });
  if (error instanceof PayoutPixKeyChangePendingError)
    return new ConflictException({
      statusCode: 409,
      error: 'PIX_KEY_CHANGE_PENDING',
      message: 'A Pix key change is pending.',
    });
  if (error instanceof PayoutAmountMismatchError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYOUT_AMOUNT_MISMATCH',
      message: 'The payout amount does not match its commissions and adjustments.',
      amountCents: error.amountCents,
      itemsCents: error.itemsCents,
    });
  if (error instanceof PayoutBelowMinimumError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYOUT_BELOW_MINIMUM',
      message: 'Below the payout minimum after removing the reversed commissions. Reject it.',
      amountCents: error.amountCents,
      minimumCents: error.minimumCents,
    });
  if (error instanceof PayoutHasHeldCommissionError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYOUT_HELD',
      message: 'A commission of this payout is blocked or held. Release or reject the payout.',
    });
  if (error instanceof PayoutStillHeldError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYOUT_HELD',
      message: 'A commission of this payout is still being refunded or disputed.',
    });
  if (error instanceof ReferrerNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'REFERRER_NOT_FOUND',
      message: 'Referrer not found.',
    });
  if (error instanceof CommissionNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'COMMISSION_NOT_FOUND',
      message: 'Commission not found.',
    });
  if (error instanceof CommissionNotBlockableError)
    return new ConflictException({
      statusCode: 409,
      error: 'COMMISSION_NOT_BLOCKABLE',
      message: 'This commission cannot be blocked or unblocked in its current status.',
      status: error.status,
    });
  if (error instanceof NotClosingError)
    return new ConflictException({
      statusCode: 409,
      error: 'NOT_CLOSING',
      message: 'This account is not in closing: there is no stored balance to pay.',
    });
  if (error instanceof ClosingPayoutOpenError)
    return new ConflictException({
      statusCode: 409,
      error: 'PAYOUT_OPEN',
      message: 'There is an open payout; it already points to a Pix key.',
    });
  if (error instanceof ReferrerTaxIdInUseError)
    return new ConflictException({
      statusCode: 409,
      error: 'TAX_ID_IN_USE',
      message: 'This CPF or CNPJ already belongs to another referrer.',
    });
  if (error instanceof ReferrerAccountClosedError)
    return new ForbiddenException({
      statusCode: 403,
      error: 'ACTION_NOT_ALLOWED',
      message: 'This account was deleted.',
    });
  if (error instanceof ReferrerAlreadyBlockedError)
    return new ConflictException({
      statusCode: 409,
      error: 'ALREADY_BLOCKED',
      message: 'The referrer is already blocked.',
    });
  if (error instanceof ReferrerNotBlockedError)
    return new ConflictException({
      statusCode: 409,
      error: 'NOT_BLOCKED',
      message: 'The referrer is not blocked.',
    });
  if (error instanceof InvalidReferrerTaxIdError)
    return validationError({ errors: [{ path: 'taxId', code: 'IS_TAX_ID', params: {} }] });
  return toBillingHttpError(error);
}
