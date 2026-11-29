import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import multer from 'multer';
import { PIX_QR_IMAGE_MAX_BYTES } from '@/modules/gifts/domain/pix-key-data';
import { validationError } from '@/shared/http/validation-errors';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PIX_QR_IMAGE_MAX_BYTES, files: 1, fields: 0 },
}).single('file');

/**
 * A imagem do QR no campo file do multipart, em memória e sem guardar (Chave Pix
 * do casal RN03): acima de 4 MB, 413. É um guard, para o envio acontecer antes
 * de qualquer transação. Um corpo JSON (o copia e cola) passa direto.
 */
@Injectable()
export class PixQrUploadGuard implements CanActivate {
  canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    return new Promise((resolve, reject) => {
      upload(request, response, (error: unknown) => {
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          reject(
            new HttpException(
              {
                statusCode: 413,
                error: 'FILE_TOO_LARGE',
                message: 'The file is larger than 4 MB.',
                maxBytes: PIX_QR_IMAGE_MAX_BYTES,
              },
              HttpStatus.PAYLOAD_TOO_LARGE,
            ),
          );
          return;
        }
        // Campo a mais, outro nome de campo ou multipart truncado.
        if (error) {
          reject(
            validationError({ errors: [{ path: 'file', code: 'INVALID_UPLOAD', params: {} }] }),
          );
          return;
        }
        resolve(true);
      });
    });
  }
}
