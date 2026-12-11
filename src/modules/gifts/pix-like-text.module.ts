import { Module } from '@nestjs/common';
import { producerQueue } from '@/shared/jobs/producer-queue';
import { PIX_KEY_EMAILS } from './application/ports/pix-key-emails.port';
import { PIX_KEY_NOTICE_SIGNAL } from './application/ports/pix-key-notice-outbox.port';
import { PIX_KEY_STORE } from './application/ports/pix-key-store.port';
import { PIX_LIKE_TEXT_STORE } from './application/ports/pix-like-text-store.port';
import { ConfirmPixLikeText } from './application/pix-key/confirm-pix-like-text.use-case';
import { PixKeyNoticeSealer } from './application/pix-key/pix-key-notice-sealer.service';
import { PixKeyNotices } from './application/pix-key/pix-key-notices.service';
import { BullmqPixKeyNoticeSignal } from './infrastructure/jobs/bullmq-pix-key-notice-signal';
import { PIX_KEY_NOTICES_QUEUE } from './infrastructure/jobs/pix-key-notices.queue';
import { TemplatePixKeyEmails } from './infrastructure/mail/template-pix-key-emails';
import { PrismaPixKeyStore } from './infrastructure/persistence/prisma-pix-key.store';
import { PrismaPixLikeTextStore } from './infrastructure/persistence/prisma-pix-like-text.store';

/**
 * O aviso do texto com chave Pix (Agradecimento RN11), para o Site. Não importa
 * o Site (o GiftsModule importa): o Site importa este módulo. Só da API; quem
 * consome a fila dos avisos é o worker.
 */
@Module({
  imports: [producerQueue(PIX_KEY_NOTICES_QUEUE)],
  providers: [
    { provide: PIX_KEY_STORE, useClass: PrismaPixKeyStore },
    { provide: PIX_KEY_EMAILS, useClass: TemplatePixKeyEmails },
    { provide: PIX_KEY_NOTICE_SIGNAL, useClass: BullmqPixKeyNoticeSignal },
    { provide: PIX_LIKE_TEXT_STORE, useClass: PrismaPixLikeTextStore },
    PixKeyNoticeSealer,
    PixKeyNotices,
    ConfirmPixLikeText,
  ],
  exports: [ConfirmPixLikeText],
})
export class PixLikeTextModule {}
