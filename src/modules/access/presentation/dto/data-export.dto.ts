import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class DataExportRequestedResponse {
  /** O e-mail da conta, mascarado: o link foi para lá. */
  @ApiProperty() emailMasked: string;
  /** O link vale 24 horas. */
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
}

export class DataExportDownloadBody {
  /** O token do fragmento do link do e-mail. */
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) token: string;
}

/** O arquivo da conta (Conta RN20): contas, vínculos e o índice das exportações dos casamentos. */
export class DataExportFileResponse {
  @ApiProperty({ format: 'date-time' }) generatedAt: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) account: Record<string, unknown>;
  @ApiProperty({ type: [Object] }) loginMethods: Record<string, unknown>[];
  @ApiProperty({ type: [Object] }) weddings: Record<string, unknown>[];
  @ApiProperty({ type: [Object] }) eventStaff: Record<string, unknown>[];
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  referrer: Record<string, unknown> | null;
  @ApiProperty({ type: [Object] }) organizations: Record<string, unknown>[];
}

export class DataExportNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['DATA_EXPORT_NOT_FOUND'] }) error: 'DATA_EXPORT_NOT_FOUND';
  @ApiProperty() message: string;
}

export class DataExportExpiredErrorBody {
  static readonly status = 410;
  @ApiProperty({ enum: [410] }) statusCode: 410;
  @ApiProperty({ enum: ['DATA_EXPORT_EXPIRED'] }) error: 'DATA_EXPORT_EXPIRED';
  @ApiProperty() message: string;
}

export class TooManyDataExportsErrorBody {
  static readonly status = 429;
  @ApiProperty({ enum: [429] }) statusCode: 429;
  @ApiProperty({ enum: ['TOO_MANY_DATA_EXPORTS'] }) error: 'TOO_MANY_DATA_EXPORTS';
  @ApiProperty() message: string;
  /** Quando o próximo pedido volta a valer. */
  @ApiProperty({ format: 'date-time' }) availableAt: string;
}
