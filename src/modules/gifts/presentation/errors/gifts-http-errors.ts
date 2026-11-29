import { UnprocessableEntityException } from '@nestjs/common';
import { toHttpError as toAccessHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import {
  PixQrDynamicError,
  PixQrFileTypeError,
  PixQrInvalidError,
  PixQrMissingError,
  PixQrUnreadableError,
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
  return toAccessHttpError(error);
}
