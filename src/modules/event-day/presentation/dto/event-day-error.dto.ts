import { ApiProperty } from '@nestjs/swagger';

export class SeatingTableNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['SEATING_TABLE_NOT_FOUND'] }) error: 'SEATING_TABLE_NOT_FOUND';
  @ApiProperty() message: string;
}

export class TableNameTakenErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['TABLE_NAME_TAKEN'] }) error: 'TABLE_NAME_TAKEN';
  @ApiProperty() message: string;
}

export class TableLimitReachedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['TABLE_LIMIT_REACHED'] }) error: 'TABLE_LIMIT_REACHED';
  @ApiProperty() message: string;
}

export class SeatingTableVersionConflictErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['SEATING_TABLE_VERSION_CONFLICT'] })
  error: 'SEATING_TABLE_VERSION_CONFLICT';
  @ApiProperty() message: string;
}

export class GuestDeclinedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['GUEST_DECLINED'] }) error: 'GUEST_DECLINED';
  @ApiProperty() message: string;
}

export class CheckInQrInvalidErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['CHECK_IN_QR_INVALID'] }) error: 'CHECK_IN_QR_INVALID';
  @ApiProperty() message: string;
}

export class CheckInClosedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['CHECK_IN_CLOSED'] }) error: 'CHECK_IN_CLOSED';
  @ApiProperty() message: string;
}
