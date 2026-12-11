import { ApiProperty } from '@nestjs/swagger';

/** O e-mail digitado não é o da conta (Conta RN08; 475, A6). */
export class EmailConfirmationMismatchErrorBody {
  static readonly status = 400;
  @ApiProperty({ enum: [400] }) statusCode: 400;
  @ApiProperty({ enum: ['EMAIL_CONFIRMATION_MISMATCH'] }) error: 'EMAIL_CONFIRMATION_MISMATCH';
  @ApiProperty() message: string;
}

/** Admin e suporte saem por processo interno (Conta RN17). */
export class AccountDeletionNotAllowedErrorBody {
  static readonly status = 403;
  @ApiProperty({ enum: [403] }) statusCode: 403;
  @ApiProperty({ enum: ['ACCOUNT_DELETION_NOT_ALLOWED'] }) error: 'ACCOUNT_DELETION_NOT_ALLOWED';
  @ApiProperty() message: string;
}

/**
 * Já há um pedido aberto, ou a rota está congelada nos 7 dias (Conta RN09;
 * `x-frozen-during-account-deletion`).
 */
export class AccountDeletionScheduledErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['ACCOUNT_DELETION_SCHEDULED'] }) error: 'ACCOUNT_DELETION_SCHEDULED';
  @ApiProperty() message: string;
  /** 00:00 de Brasília do dia em que o acesso sai. */
  @ApiProperty({ format: 'date-time' }) accessEndsAt: string;
}

/** Não há pedido de exclusão para cancelar (já cancelado, ou concluído noutro aparelho). */
export class NoAccountDeletionErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['NO_ACCOUNT_DELETION'] }) error: 'NO_ACCOUNT_DELETION';
  @ApiProperty() message: string;
}
