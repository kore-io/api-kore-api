import { Module } from '@nestjs/common';
import { AccessModule } from '@/modules/access/access.module';
import { PIX_QR_IMAGE_READER } from './application/ports/pix-qr-image-reader.port';
import { PIX_QR_RENDERER } from './application/ports/pix-qr-renderer.port';
import { PreviewPixQr } from './application/pix-key/preview-pix-qr.use-case';
import { ReadPixQr } from './application/pix-key/read-pix-qr.use-case';
import { JsqrPixQrImageReader } from './infrastructure/providers/jsqr-pix-qr-image-reader';
import { QrcodePixQrRenderer } from './infrastructure/providers/qrcode-pix-qr-renderer';
import { PixKeyController } from './presentation/controllers/pix-key.controller';

/** Contexto Presentes (F7): a chave Pix do casal, a lista, o código Pix e os informados. */
@Module({
  imports: [AccessModule],
  controllers: [PixKeyController],
  providers: [
    { provide: PIX_QR_IMAGE_READER, useClass: JsqrPixQrImageReader },
    { provide: PIX_QR_RENDERER, useClass: QrcodePixQrRenderer },
    ReadPixQr,
    PreviewPixQr,
  ],
})
export class GiftsModule {}
