import {
  ConflictException,
  GoneException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { toHttpError as toAccessHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import {
  PixKeyCancelRateLimitedError,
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
    error instanceof PixKeyCancelRateLimitedError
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
