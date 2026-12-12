import { ApiProperty } from '@nestjs/swagger';

/** Fora do staff (Backoffice - acesso RN01): sem dizer qual dos motivos. */
export class StaffOnlyErrorBody {
  static readonly status = 403;
  @ApiProperty({ enum: [403] }) statusCode: 403;
  @ApiProperty({ enum: ['STAFF_ONLY'] }) error: 'STAFF_ONLY';
  @ApiProperty() message: string;
}

export class AlreadyBlockedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['ALREADY_BLOCKED'] }) error: 'ALREADY_BLOCKED';
  @ApiProperty() message: string;
}

export class NotBlockedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['NOT_BLOCKED'] }) error: 'NOT_BLOCKED';
  @ApiProperty() message: string;
}

export class AlertNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['ALERT_NOT_FOUND'] }) error: 'ALERT_NOT_FOUND';
  @ApiProperty() message: string;
}

export class AlertAlreadyResolvedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['ALERT_ALREADY_RESOLVED'] }) error: 'ALERT_ALREADY_RESOLVED';
  @ApiProperty() message: string;
}

export class AlreadyPaidErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['ALREADY_PAID'] }) error: 'ALREADY_PAID';
  @ApiProperty() message: string;
  /** Quando a publicação foi paga ("Indisponível: a publicação foi paga em 10/08."). */
  @ApiProperty({ format: 'date-time' }) paidAt: string;
}

export class ReassignPaymentPendingErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYMENT_PENDING'] }) error: 'PAYMENT_PENDING';
  @ApiProperty() message: string;
}

export class ReferrerNotActiveErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['REFERRER_NOT_ACTIVE'] }) error: 'REFERRER_NOT_ACTIVE';
  @ApiProperty() message: string;
}

export class GuestNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['GUEST_NOT_FOUND'] }) error: 'GUEST_NOT_FOUND';
  @ApiProperty() message: string;
}

export class SelfReferralErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['SELF_REFERRAL'] }) error: 'SELF_REFERRAL';
  @ApiProperty() message: string;
}
export class ChecksRequiredErrorBody {
  static readonly status = 422;
  @ApiProperty({ enum: [422] }) statusCode: 422;
  @ApiProperty({ enum: ['CHECKS_REQUIRED'] }) error: 'CHECKS_REQUIRED';
  @ApiProperty() message: string;
}

export class ChecksFailedErrorBody {
  static readonly status = 422;
  @ApiProperty({ enum: [422] }) statusCode: 422;
  @ApiProperty({ enum: ['CHECKS_FAILED'] }) error: 'CHECKS_FAILED';
  @ApiProperty() message: string;
}

export class EmailInUseErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['EMAIL_IN_USE'] }) error: 'EMAIL_IN_USE';
  @ApiProperty() message: string;
}

/** O limite do atendente no dia (decisão 253(1)): "Você chegou ao limite de trocas de hoje. Peça ao Admin." */
export class AccessChangeRateLimitedErrorBody {
  static readonly status = 429;
  @ApiProperty({ enum: [429] }) statusCode: 429;
  @ApiProperty({ enum: ['RATE_LIMITED'] }) error: 'RATE_LIMITED';
  @ApiProperty() message: string;
  /** O começo do próximo dia de Brasília. */
  @ApiProperty({ format: 'date-time' }) retryAt: string;
}

/** A 2ª troca na mesma pessoa em 7 dias é só do Admin (decisões 253(1) e 402(2)). */
export class AccessEmailChangeTooSoonErrorBody {
  static readonly status = 403;
  @ApiProperty({ enum: [403] }) statusCode: 403;
  @ApiProperty({ enum: ['ACCESS_EMAIL_CHANGE_TOO_SOON'] }) error: 'ACCESS_EMAIL_CHANGE_TOO_SOON';
  @ApiProperty() message: string;
}

export class AccessEmailLockedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['ACCESS_EMAIL_LOCKED'] }) error: 'ACCESS_EMAIL_LOCKED';
  @ApiProperty() message: string;
  @ApiProperty({ format: 'date-time' }) availableAt: string;
}

export class NotLockedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['NOT_LOCKED'] }) error: 'NOT_LOCKED';
  @ApiProperty() message: string;
}

export class UnlockTooSoonErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['UNLOCK_TOO_SOON'] }) error: 'UNLOCK_TOO_SOON';
  @ApiProperty() message: string;
  @ApiProperty({ format: 'date-time' }) availableAt: string;
}

export class NoOwnerErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['NO_OWNER'] }) error: 'NO_OWNER';
  @ApiProperty() message: string;
}

export class SupportSessionNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['SUPPORT_SESSION_NOT_FOUND'] }) error: 'SUPPORT_SESSION_NOT_FOUND';
  @ApiProperty() message: string;
}

/** A fila de Repasses (Backoffice - cobrança RN09; Contrato de API e decisão 259(3)). */
export class PayoutNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['PAYOUT_NOT_FOUND'] }) error: 'PAYOUT_NOT_FOUND';
  @ApiProperty() message: string;
}

export class PayoutNotRequestedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYOUT_NOT_REQUESTED'] }) error: 'PAYOUT_NOT_REQUESTED';
  @ApiProperty() message: string;
  /** O estado atual do repasse. */
  @ApiProperty() status: string;
}

export class PayoutHeldErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYOUT_HELD'] }) error: 'PAYOUT_HELD';
  @ApiProperty() message: string;
}

/** Tentar de novo fora de processing, Liberar fora de held. */
export class PayoutStatusConflictErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYOUT_STATUS_CONFLICT'] }) error: 'PAYOUT_STATUS_CONFLICT';
  @ApiProperty() message: string;
  @ApiProperty() status: string;
}

/** Tentar de novo em processing sem o alerta payout_failed aberto (decisão 355(1)). */
export class PayoutNotFailedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYOUT_NOT_FAILED'] }) error: 'PAYOUT_NOT_FAILED';
  @ApiProperty() message: string;
}

/** O gateway não respondeu à consulta do Tentar de novo; nada muda no repasse (decisão 355(1)). */
export class PayoutGatewayUnavailableErrorBody {
  static readonly status = 503;
  @ApiProperty({ enum: [503] }) statusCode: 503;
  @ApiProperty({ enum: ['GATEWAY_UNAVAILABLE'] }) error: 'GATEWAY_UNAVAILABLE';
  @ApiProperty() message: string;
}

export class PayoutsDisabledAdminErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYOUTS_DISABLED'] }) error: 'PAYOUTS_DISABLED';
  @ApiProperty() message: string;
}

export class ReferrerBlockedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['REFERRER_BLOCKED'] }) error: 'REFERRER_BLOCKED';
  @ApiProperty() message: string;
}

export class PayoutPixKeyChangePendingErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PIX_KEY_CHANGE_PENDING'] }) error: 'PIX_KEY_CHANGE_PENDING';
  @ApiProperty() message: string;
}

export class PayoutAmountMismatchErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYOUT_AMOUNT_MISMATCH'] }) error: 'PAYOUT_AMOUNT_MISMATCH';
  @ApiProperty() message: string;
  amountCents: number;
  /** A soma das comissões não estornadas e dos ajustes. */
  itemsCents: number;
}

export class PayoutBelowMinimumAdminErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYOUT_BELOW_MINIMUM'] }) error: 'PAYOUT_BELOW_MINIMUM';
  @ApiProperty() message: string;
  /** O valor recalculado. */
  amountCents: number;
  minimumCents: number;
}

/** As ações na cerimonialista (Backoffice - cobrança RN08). */
export class ReferrerNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['REFERRER_NOT_FOUND'] }) error: 'REFERRER_NOT_FOUND';
  @ApiProperty() message: string;
}

export class NotClosingErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['NOT_CLOSING'] }) error: 'NOT_CLOSING';
  @ApiProperty() message: string;
}

export class ClosingPayoutOpenErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PAYOUT_OPEN'] }) error: 'PAYOUT_OPEN';
  @ApiProperty() message: string;
}

export class CommissionNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['COMMISSION_NOT_FOUND'] }) error: 'COMMISSION_NOT_FOUND';
  @ApiProperty() message: string;
}

export class CommissionNotBlockableErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['COMMISSION_NOT_BLOCKABLE'] }) error: 'COMMISSION_NOT_BLOCKABLE';
  @ApiProperty() message: string;
  /** O estado atual da comissão. */
  @ApiProperty() status: string;
}

class FieldErrorBody {
  @ApiProperty({ example: 'defaultRatePercent' }) path: string;
  @ApiProperty({ example: 'MAX' }) code: string;
  @ApiProperty({ type: 'object', additionalProperties: true, example: { max: 100 } })
  params: Record<string, unknown>;
}

/** A Indicação fora do formato (Backoffice - cobrança RN10; decisão 78). */
export class ReferralSettingsOutOfRangeErrorBody {
  static readonly status = 422;
  @ApiProperty({ enum: [422] }) statusCode: 422;
  @ApiProperty({ enum: ['REFERRAL_SETTINGS_OUT_OF_RANGE'] })
  error: 'REFERRAL_SETTINGS_OUT_OF_RANGE';
  @ApiProperty({ type: [String] }) message: string[];
  @ApiProperty({ type: [FieldErrorBody] }) errors: FieldErrorBody[];
}

/** O Testar conexão de uma integração que ainda não existe (o mapa; decisão 267(1)). */
export class IntegrationNotConfiguredErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['INTEGRATION_NOT_CONFIGURED'] }) error: 'INTEGRATION_NOT_CONFIGURED';
  @ApiProperty() message: string;
}

/** Conta 484(15)(B): a assessoria não existe. */
export class OrganizationNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['ORGANIZATION_NOT_FOUND'] }) error: 'ORGANIZATION_NOT_FOUND';
  @ApiProperty() message: string;
}

/** A assessoria já tem dona: o Admin só indica quando não há. */
export class OrganizationHasOwnerErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['ORGANIZATION_HAS_OWNER'] }) error: 'ORGANIZATION_HAS_OWNER';
  @ApiProperty() message: string;
}

/** Quem o Admin indicou não é membro ativo da assessoria. */
export class NotAnOrganizationMemberErrorBody {
  static readonly status = 422;
  @ApiProperty({ enum: [422] }) statusCode: 422;
  @ApiProperty({ enum: ['NOT_AN_ORGANIZATION_MEMBER'] }) error: 'NOT_AN_ORGANIZATION_MEMBER';
  @ApiProperty() message: string;
}
