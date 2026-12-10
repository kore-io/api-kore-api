import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { validationError } from '@/shared/http/validation-errors';
import {
  EventStaffAcceptanceMissingError,
  EventStaffAlreadyInvitedError,
  EventStaffEmailMismatchError,
  EventStaffInvitationRateLimitedError,
  EventStaffInviteRateLimitedError,
  EventStaffLimitReachedError,
  EventStaffNotFoundError,
  EventStaffWindowEndedError,
} from '@/modules/access/domain/event-staff/event-staff.errors';
import { toHttpError } from '@/modules/access/presentation/errors/access-http-errors';

const conflict = (error: string, message: string) =>
  new ConflictException({ statusCode: 409, error, message });

/** Erros da equipe do evento para HTTP; os outros seguem o mapa do Acesso. */
export function toEventStaffHttpError(error: unknown): unknown {
  if (error instanceof EventStaffNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'EVENT_STAFF_NOT_FOUND',
      message: 'Event staff access not found.',
    });
  if (error instanceof EventStaffAlreadyInvitedError)
    return conflict('EVENT_STAFF_ALREADY_INVITED', 'This e-mail already has an invitation.');
  if (error instanceof EventStaffLimitReachedError)
    return conflict('EVENT_STAFF_LIMIT_REACHED', 'The event staff is full.');
  if (error instanceof EventStaffWindowEndedError)
    return conflict('EVENT_STAFF_WINDOW_ENDED', 'The event has already happened.');
  if (error instanceof EventStaffEmailMismatchError)
    return new ForbiddenException({
      statusCode: 403,
      error: 'EVENT_STAFF_EMAIL_MISMATCH',
      message: 'The invitation was sent to another e-mail.',
      emailMasked: error.emailMasked,
    });
  if (
    error instanceof EventStaffInviteRateLimitedError ||
    error instanceof EventStaffInvitationRateLimitedError
  )
    return new HttpException(
      { statusCode: 429, error: 'RATE_LIMITED', message: 'Too many requests.' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  if (error instanceof EventStaffAcceptanceMissingError)
    return validationError({
      errors: error.fields.map((path) => ({ path, code: 'REQUIRED', params: {} })),
    });
  return toHttpError(error);
}
