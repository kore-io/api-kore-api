import { ApiProperty } from '@nestjs/swagger';

export class PixQrImageTooLargeErrorBody {
  static readonly status = 413;
  @ApiProperty({ enum: [413] }) statusCode: 413;
  @ApiProperty({ enum: ['FILE_TOO_LARGE'] }) error: 'FILE_TOO_LARGE';
  @ApiProperty() message: string;
  @ApiProperty() maxBytes: number;
}

export class PixQrUnreadableErrorBody {
  static readonly status = 422;
  @ApiProperty({ enum: [422] }) statusCode: 422;
  @ApiProperty({ enum: ['PIX_QR_UNREADABLE'] }) error: 'PIX_QR_UNREADABLE';
  @ApiProperty() message: string;
}

export class PixQrDynamicErrorBody {
  static readonly status = 422;
  @ApiProperty({ enum: [422] }) statusCode: 422;
  @ApiProperty({ enum: ['PIX_QR_DYNAMIC'] }) error: 'PIX_QR_DYNAMIC';
  @ApiProperty() message: string;
}

export class PixQrInvalidErrorBody {
  static readonly status = 422;
  @ApiProperty({ enum: [422] }) statusCode: 422;
  @ApiProperty({ enum: ['PIX_QR_INVALID'] }) error: 'PIX_QR_INVALID';
  @ApiProperty() message: string;
}

export class WeddingPixKeyPendingErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PIX_KEY_CHANGE_PENDING'] }) error: 'PIX_KEY_CHANGE_PENDING';
  @ApiProperty() message: string;
  @ApiProperty({ format: 'date-time' }) requestedAt: string;
  /** Só na troca já confirmada: quando a chave nova vale. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) activeFrom: string | null;
}

export class WeddingPixKeyLockedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['RECENT_ACCESS_CHANGE'] }) error: 'RECENT_ACCESS_CHANGE';
  @ApiProperty() message: string;
  @ApiProperty({ format: 'date-time' }) availableAt: string;
  /** O e-mail de acesso trocado, ou a entrada ou saída de uma pessoa do casal. */
  @ApiProperty({ enum: ['access_email', 'owners'] }) cause: 'access_email' | 'owners';
}

export class WeddingPixKeyNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['PIX_KEY_NOT_FOUND'] }) error: 'PIX_KEY_NOT_FOUND';
  @ApiProperty() message: string;
}

export class WeddingPixKeyLinkExpiredErrorBody {
  static readonly status = 410;
  @ApiProperty({ enum: [410] }) statusCode: 410;
  @ApiProperty({ enum: ['PIX_KEY_LINK_EXPIRED'] }) error: 'PIX_KEY_LINK_EXPIRED';
  @ApiProperty() message: string;
}

export class GiftNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['GIFT_NOT_FOUND'] }) error: 'GIFT_NOT_FOUND';
  @ApiProperty() message: string;
}

export class GiftLimitReachedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['GIFT_LIMIT_REACHED'] }) error: 'GIFT_LIMIT_REACHED';
  @ApiProperty() message: string;
}

export class GiftHasDeclarationsErrorBody {
  static readonly status = 403;
  @ApiProperty({ enum: [403] }) statusCode: 403;
  @ApiProperty({ enum: ['GIFT_HAS_DECLARATIONS'] }) error: 'GIFT_HAS_DECLARATIONS';
  @ApiProperty() message: string;
}

export class SectionUnavailableErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['SECTION_UNAVAILABLE'] }) error: 'SECTION_UNAVAILABLE';
  @ApiProperty() message: string;
}

export class PixKeyUnavailableErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['PIX_KEY_UNAVAILABLE'] }) error: 'PIX_KEY_UNAVAILABLE';
  @ApiProperty() message: string;
}

/** Já desfeito, de outro grupo ou de um presente fora da lista (Presentes informados RN05). */
export class DeclarationNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['DECLARATION_NOT_FOUND'] }) error: 'DECLARATION_NOT_FOUND';
  @ApiProperty() message: string;
}
