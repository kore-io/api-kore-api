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
