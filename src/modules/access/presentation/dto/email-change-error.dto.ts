import { ApiProperty } from '@nestjs/swagger';

export class EmailChangeNotAllowedErrorBody {
  static readonly status = 403;
  @ApiProperty({ enum: [403] }) statusCode: 403;
  @ApiProperty({ enum: ['EMAIL_CHANGE_NOT_ALLOWED'] }) error: 'EMAIL_CHANGE_NOT_ALLOWED';
  @ApiProperty() message: string;
}

export class EmailChangeTooSoonErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['EMAIL_CHANGE_TOO_SOON'] }) error: 'EMAIL_CHANGE_TOO_SOON';
  @ApiProperty() message: string;
  @ApiProperty({ format: 'date-time' }) availableAt: string;
}

/** O código errado na troca do e-mail: 422, e não o 401 do login. */
export class WrongEmailChangeCodeErrorBody {
  static readonly status = 422;
  @ApiProperty({ enum: [422] }) statusCode: 422;
  @ApiProperty({ enum: ['INVALID_CODE'] }) error: 'INVALID_CODE';
  @ApiProperty() message: string;
  @ApiProperty() attemptsLeft: number;
}

export class EmailChangeLinkExpiredErrorBody {
  static readonly status = 410;
  @ApiProperty({ enum: [410] }) statusCode: 410;
  @ApiProperty({ enum: ['EMAIL_CHANGE_LINK_EXPIRED'] }) error: 'EMAIL_CHANGE_LINK_EXPIRED';
  @ApiProperty() message: string;
}

export class EmailChangeLinkUsedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['EMAIL_CHANGE_LINK_USED'] }) error: 'EMAIL_CHANGE_LINK_USED';
  @ApiProperty() message: string;
}

/** O endereço antigo está em outra conta: nada mudou e o link continua valendo. */
export class EmailChangeCancelUnavailableErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['EMAIL_CHANGE_CANCEL_UNAVAILABLE'] })
  error: 'EMAIL_CHANGE_CANCEL_UNAVAILABLE';
  @ApiProperty() message: string;
}

/** O endereço foi trocado há pouco e ainda pode voltar para a conta de antes. */
export class EmailReservedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['EMAIL_RESERVED'] }) error: 'EMAIL_RESERVED';
  @ApiProperty() message: string;
}
