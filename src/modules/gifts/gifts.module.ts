import { Module } from '@nestjs/common';
import { AccessModule } from '@/modules/access/access.module';
import { PIX_QR_IMAGE_READER } from './application/ports/pix-qr-image-reader.port';
import { PIX_QR_RENDERER } from './application/ports/pix-qr-renderer.port';
import { PreviewPixQr } from './application/pix-key/preview-pix-qr.use-case';
import { PIX_KEY_MAILER } from './application/ports/pix-key-mailer.port';
import { PIX_KEY_STORE } from './application/ports/pix-key-store.port';
import { ConfirmPixKey } from './application/pix-key/confirm-pix-key.use-case';
import { GetPixKey } from './application/pix-key/get-pix-key.use-case';
import { PixKeyNotices } from './application/pix-key/pix-key-notices.service';
import { RequestPixKey } from './application/pix-key/request-pix-key.use-case';
import { OutboxPixKeyMailer } from './infrastructure/mail/outbox-pix-key-mailer';
import { PrismaPixKeyStore } from './infrastructure/persistence/prisma-pix-key.store';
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
    { provide: PIX_KEY_STORE, useClass: PrismaPixKeyStore },
    { provide: PIX_KEY_MAILER, useClass: OutboxPixKeyMailer },
    PixKeyNotices,
    GetPixKey,
    RequestPixKey,
    ConfirmPixKey,
  ],
})
export class GiftsModule {}
