import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { SPREADSHEET_MAX_BYTES } from '@/modules/guests/presentation/http/guards/spreadsheet-upload.guard';
import { UNZIPPED_MAX_BYTES } from '@/modules/guests/infrastructure/providers/exceljs-spreadsheet-reader';
import { IMPORT_GUESTS_MAX } from '@/modules/guests/domain/imports/paste-list';
import { toHttpError as toAccessHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import { validationError } from '@/shared/http/validation-errors';
import {
  AlreadyRespondedError,
  FileTooLargeError,
  NothingToExportError,
  NothingToImportError,
  SpreadsheetRefusedError,
  DuplicateGuestError,
  TooManyGuestsError,
  EmptyPlusOneError,
  GuestFieldsInvalidError,
  GuestNotFoundError,
  LastGuestError,
  PartyNotFoundError,
  PlusOnesInUseError,
  TagLimitReachedError,
  TagNameTakenError,
  TagNotFoundError,
  TrashItemNotFoundError,
  TrashSourceFullError,
} from '@/modules/guests/domain/guests.errors';

/**
 * Erros do contexto Convidados para HTTP. Os da autorização central (404
 * WEDDING_NOT_FOUND e 403 ACTION_NOT_ALLOWED) seguem o mapa do Acesso.
 */
export function toHttpError(error: unknown): unknown {
  if (error instanceof GuestFieldsInvalidError) return validationError({ errors: error.issues });
  if (error instanceof PartyNotFoundError) {
    return new NotFoundException({
      statusCode: 404,
      error: 'PARTY_NOT_FOUND',
      message: 'Party not found.',
    });
  }
  if (error instanceof GuestNotFoundError) {
    return new NotFoundException({
      statusCode: 404,
      error: 'GUEST_NOT_FOUND',
      message: 'Guest not found.',
    });
  }
  if (error instanceof LastGuestError) {
    return new ConflictException({
      statusCode: 409,
      error: 'LAST_GUEST',
      message: 'The party needs at least one named guest.',
    });
  }
  if (error instanceof EmptyPlusOneError) {
    return new ConflictException({
      statusCode: 409,
      error: 'EMPTY_PLUS_ONE',
      message: 'An empty plus-one slot cannot be moved or trashed.',
    });
  }
  if (error instanceof PlusOnesInUseError) {
    return new ConflictException({
      statusCode: 409,
      error: 'PLUS_ONES_IN_USE',
      message: 'There are more filled or answered plus-ones than the slots asked.',
      inUse: error.inUse,
    });
  }
  if (error instanceof TagNotFoundError) {
    return new NotFoundException({
      statusCode: 404,
      error: 'TAG_NOT_FOUND',
      message: 'Tag not found.',
    });
  }
  if (error instanceof TagLimitReachedError) {
    return new ConflictException({
      statusCode: 409,
      error: 'TAG_LIMIT_REACHED',
      message: 'The wedding already has 10 active tags.',
    });
  }
  if (error instanceof TagNameTakenError) {
    return new ConflictException({
      statusCode: 409,
      error: 'TAG_NAME_TAKEN',
      message: 'Another active tag already has this name.',
      ...(error.conflictName ? { conflictName: error.conflictName } : {}),
    });
  }
  if (error instanceof AlreadyRespondedError) {
    return new ForbiddenException({
      statusCode: 403,
      error: 'ALREADY_RESPONDED',
      message: 'Only the couple can trash who already answered.',
    });
  }
  if (error instanceof TrashItemNotFoundError) {
    return new NotFoundException({
      statusCode: 404,
      error: 'TRASH_ITEM_NOT_FOUND',
      message: 'Item not found in the trash.',
    });
  }
  if (error instanceof TrashSourceFullError) {
    return new ConflictException({
      statusCode: 409,
      error: 'GIFT_LIMIT_REACHED',
      message: 'The gift list is full.',
    });
  }
  if (error instanceof TooManyGuestsError) {
    return new UnprocessableEntityException({
      statusCode: 422,
      error: 'TOO_MANY_GUESTS',
      message: 'The import has more than 1000 guests.',
      max: IMPORT_GUESTS_MAX,
    });
  }
  if (error instanceof DuplicateGuestError) {
    return new UnprocessableEntityException({
      statusCode: 422,
      error: 'DUPLICATE',
      message: 'A name repeats in the same party.',
      path: error.path,
    });
  }
  if (error instanceof FileTooLargeError) {
    return new HttpException(
      {
        statusCode: 413,
        error: 'FILE_TOO_LARGE',
        message: 'The unzipped file is larger than 50 MB.',
        maxBytes: SPREADSHEET_MAX_BYTES,
        unzippedMaxBytes: UNZIPPED_MAX_BYTES,
      },
      HttpStatus.PAYLOAD_TOO_LARGE,
    );
  }
  if (error instanceof SpreadsheetRefusedError) {
    return new UnprocessableEntityException({
      statusCode: 422,
      error: error.code,
      message: 'The spreadsheet was refused.',
    });
  }
  if (error instanceof NothingToImportError) {
    return new ConflictException({
      statusCode: 409,
      error: 'NOTHING_TO_IMPORT',
      message: 'The spreadsheet has no valid row.',
    });
  }
  if (error instanceof NothingToExportError) {
    return new ConflictException({
      statusCode: 409,
      error: 'NOTHING_TO_EXPORT',
      message: 'No guest matches the filter.',
    });
  }
  return toAccessHttpError(error);
}
