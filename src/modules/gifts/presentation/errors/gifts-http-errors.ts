import {
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { toHttpError as toAccessHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import {
  GiftFieldsInvalidError,
  DeclarationKeyReusedError,
  DeclarationLimitError,
  DeclarationNotFoundError,
  DeclarationSignerInvalidError,
  DeclarationCursorInvalidError,
  NoDeclaredGiftsToExportError,
  GiftHasDeclarationsError,
  GiftImageNotFoundError,
  GiftLimitReachedError,
  GiftNotFoundError,
  GiftSectionUnavailableError,
  PixKeyCancelRateLimitedError,
  PixKeyUnavailableError,
  PixQrDynamicError,
  PixQrFileTypeError,
  PixQrInvalidError,
  PixQrMissingError,
  PixQrUnreadableError,
  WeddingPixKeyLinkExpiredError,
  WeddingPixKeyLockedError,
  WeddingPixKeyNotFoundError,
  WeddingPixKeyPendingError,
  WeddingPixKeyRateLimitedError,
} from '@/modules/gifts/domain/gifts.errors';
import { validationError } from '@/shared/http/validation-errors';

const unprocessable = (error: string, message: string) =>
  new UnprocessableEntityException({ statusCode: 422, error, message });

/** Erros dos presentes para HTTP; os de acesso seguem o mapa do Access. */
export function toHttpError(error: unknown): unknown {
  if (error instanceof PixKeyUnavailableError)
    return new ConflictException({
      statusCode: 409,
      error: 'PIX_KEY_UNAVAILABLE',
      message: 'There is no Pix key in force.',
    });
  if (error instanceof GiftSectionUnavailableError)
    return new NotFoundException({
      statusCode: 404,
      error: 'SECTION_UNAVAILABLE',
      message: 'The gifts section is not available.',
    });
  if (error instanceof GiftNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'GIFT_NOT_FOUND',
      message: 'Gift not found.',
    });
  if (error instanceof GiftImageNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'IMAGE_NOT_FOUND',
      message: 'Image not found or not ready.',
    });
  if (error instanceof GiftHasDeclarationsError)
    return new ForbiddenException({
      statusCode: 403,
      error: 'GIFT_HAS_DECLARATIONS',
      message: 'Only the couple can remove a declared gift.',
    });
  if (error instanceof GiftLimitReachedError)
    return new ConflictException({
      statusCode: 409,
      error: 'GIFT_LIMIT_REACHED',
      message: 'The gift list is full.',
    });
  if (error instanceof GiftFieldsInvalidError) return validationError({ errors: error.issues });
  if (error instanceof DeclarationCursorInvalidError)
    return validationError({ errors: [{ path: 'cursor', code: 'INVALID_CURSOR', params: {} }] });
  if (error instanceof NoDeclaredGiftsToExportError)
    return new ConflictException({
      statusCode: 409,
      error: 'NOTHING_TO_EXPORT',
      message: 'There are no declared gifts to export.',
    });
  if (error instanceof DeclarationSignerInvalidError)
    return validationError({
      errors: [{ path: 'signedByGuestId', code: 'SIGNER_INVALID', params: {} }],
    });
  if (error instanceof DeclarationKeyReusedError)
    return unprocessable(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was used with another request.',
    );
  if (error instanceof DeclarationNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'DECLARATION_NOT_FOUND',
      message: 'This declaration is not available.',
    });
  if (error instanceof PixQrFileTypeError)
    return validationError({
      errors: [{ path: 'file', code: 'UNSUPPORTED_FILE_TYPE', params: {} }],
    });
  if (error instanceof PixQrMissingError)
    return validationError({ errors: [{ path: 'file', code: 'IS_NOT_EMPTY', params: {} }] });
  if (error instanceof PixQrUnreadableError)
    return unprocessable('PIX_QR_UNREADABLE', 'No QR code could be read from the image.');
  if (error instanceof PixQrDynamicError)
    return unprocessable('PIX_QR_DYNAMIC', 'This is a dynamic QR code, without the Pix key.');
  if (error instanceof PixQrInvalidError)
    return unprocessable('PIX_QR_INVALID', 'This code is not a Pix code.');
  if (error instanceof WeddingPixKeyPendingError)
    return new ConflictException({
      statusCode: 409,
      error: 'PIX_KEY_CHANGE_PENDING',
      message: 'There is already a Pix key request in progress.',
      requestedAt: error.requestedAt.toISOString(),
      activeFrom: error.activeFrom?.toISOString() ?? null,
    });
  if (error instanceof WeddingPixKeyLockedError)
    return new ConflictException({
      statusCode: 409,
      error: 'RECENT_ACCESS_CHANGE',
      message: 'The Pix key cannot change for 48 hours after a recent access change.',
      availableAt: error.availableAt.toISOString(),
      cause: error.lockCause,
    });
  if (
    error instanceof WeddingPixKeyRateLimitedError ||
    error instanceof PixKeyCancelRateLimitedError ||
    error instanceof DeclarationLimitError
  )
    return new HttpException(
      { statusCode: 429, error: 'RATE_LIMITED', message: 'Too many requests.' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  if (error instanceof WeddingPixKeyNotFoundError)
    return new NotFoundException({
      statusCode: 404,
      error: 'PIX_KEY_NOT_FOUND',
      message: 'There is no Pix key request to act on.',
    });
  if (error instanceof WeddingPixKeyLinkExpiredError)
    return new GoneException({
      statusCode: 410,
      error: 'PIX_KEY_LINK_EXPIRED',
      message: 'The confirmation link has expired.',
    });
  return toAccessHttpError(error);
}
