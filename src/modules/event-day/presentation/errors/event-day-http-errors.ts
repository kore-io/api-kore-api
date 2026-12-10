import { ConflictException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import { toHttpError as toAccessHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import {
  CheckInClosedError,
  CheckInCursorInvalidError,
  CheckInPartyNotFoundError,
  CheckInQrInvalidError,
  CheckInRateLimitedError,
  SeatingGuestDeclinedError,
  SeatingGuestNotFoundError,
  SeatingTableLimitReachedError,
  SeatingTableNameTakenError,
  SeatingTableNotFoundError,
  SeatingTableVersionConflictError,
} from '@/modules/event-day/domain/event-day.errors';
import { validationError } from '@/shared/http/validation-errors';

const conflict = (error: string, message: string) =>
  new ConflictException({ statusCode: 409, error, message });
const notFound = (error: string, message: string) =>
  new NotFoundException({ statusCode: 404, error, message });

/** Erros do Dia do evento para HTTP; os de acesso seguem o mapa do Access. */
export function toHttpError(error: unknown): unknown {
  if (error instanceof SeatingTableNotFoundError)
    return notFound('SEATING_TABLE_NOT_FOUND', 'Seating table not found.');
  if (error instanceof SeatingGuestNotFoundError)
    return notFound('GUEST_NOT_FOUND', 'Guest not found.');
  if (error instanceof SeatingGuestDeclinedError)
    return conflict('GUEST_DECLINED', 'A guest who declined cannot be seated.');
  if (error instanceof SeatingTableNameTakenError)
    return conflict('TABLE_NAME_TAKEN', 'There is already a table with this name.');
  if (error instanceof SeatingTableLimitReachedError)
    return conflict('TABLE_LIMIT_REACHED', 'The wedding already has the maximum of tables.');
  if (error instanceof SeatingTableVersionConflictError)
    return conflict('SEATING_TABLE_VERSION_CONFLICT', 'The table was changed by someone else.');
  if (error instanceof CheckInQrInvalidError)
    return notFound('CHECK_IN_QR_INVALID', 'This QR code is not valid.');
  if (error instanceof CheckInClosedError)
    return conflict('CHECK_IN_CLOSED', 'Check-in is not open.');
  if (error instanceof CheckInPartyNotFoundError)
    return notFound('PARTY_NOT_FOUND', 'Party not found.');
  if (error instanceof CheckInRateLimitedError)
    return new HttpException(
      { statusCode: 429, error: 'RATE_LIMITED', message: 'Too many requests.' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  if (error instanceof CheckInCursorInvalidError)
    return validationError({ errors: [{ path: 'cursor', code: 'INVALID_CURSOR', params: {} }] });
  return toAccessHttpError(error);
}
