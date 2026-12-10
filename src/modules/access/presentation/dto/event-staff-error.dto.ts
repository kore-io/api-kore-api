import { ApiProperty } from '@nestjs/swagger';

export class EventStaffNotFoundErrorBody {
  static readonly status = 404;
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['EVENT_STAFF_NOT_FOUND'] }) error: 'EVENT_STAFF_NOT_FOUND';
  @ApiProperty() message: string;
}

export class EventStaffAlreadyInvitedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['EVENT_STAFF_ALREADY_INVITED'] }) error: 'EVENT_STAFF_ALREADY_INVITED';
  @ApiProperty() message: string;
}

export class EventStaffLimitReachedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['EVENT_STAFF_LIMIT_REACHED'] }) error: 'EVENT_STAFF_LIMIT_REACHED';
  @ApiProperty() message: string;
}

export class EventStaffWindowEndedErrorBody {
  static readonly status = 409;
  @ApiProperty({ enum: [409] }) statusCode: 409;
  @ApiProperty({ enum: ['EVENT_STAFF_WINDOW_ENDED'] }) error: 'EVENT_STAFF_WINDOW_ENDED';
  @ApiProperty() message: string;
}

export class EventStaffEmailMismatchErrorBody {
  static readonly status = 403;
  @ApiProperty({ enum: [403] }) statusCode: 403;
  @ApiProperty({ enum: ['EVENT_STAFF_EMAIL_MISMATCH'] }) error: 'EVENT_STAFF_EMAIL_MISMATCH';
  @ApiProperty() message: string;
  /** O e-mail convidado, mascarado (decisões 410(6) e 459(5)). */
  @ApiProperty({ example: 'm***@gmail.com' }) emailMasked: string;
}
