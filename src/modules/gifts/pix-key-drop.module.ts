import { Module } from '@nestjs/common';
import { producerQueue } from '@/shared/jobs/producer-queue';
import {
  LEAVING_OWNER_PIX_KEY_DROP,
  SYSTEM_PIX_KEY_DROP,
} from './application/ports/pix-key-drop.port';
import { PIX_KEY_EMAILS } from './application/ports/pix-key-emails.port';
import { PIX_KEY_NOTICE_SIGNAL } from './application/ports/pix-key-notice-outbox.port';
import { DropLeavingOwnerPixKey } from './application/pix-key/drop-leaving-owner-pix-key.use-case';
import { DropPixKeyBySystem } from './application/pix-key/drop-pix-key-by-system.use-case';
import { PixKeyDropNotices } from './application/pix-key/pix-key-drop-notices.service';
import { PixKeyNoticeSealer } from './application/pix-key/pix-key-notice-sealer.service';
import { PrismaSystemPixKeyDrop } from './infrastructure/backoffice/prisma-system-pix-key-drop';
import { BullmqPixKeyNoticeSignal } from './infrastructure/jobs/bullmq-pix-key-notice-signal';
import { PIX_KEY_NOTICES_QUEUE } from './infrastructure/jobs/pix-key-notices.queue';
import { TemplatePixKeyEmails } from './infrastructure/mail/template-pix-key-emails';
import { PrismaLeavingOwnerPixKeyDrop } from './infrastructure/persistence/prisma-leaving-owner-pix-key-drop';

/**
 * A queda do pedido da chave Pix (Chave Pix do casal RN11), para quem muda o
 * casamento: Vínculos, Cobrança e Backoffice. Não importa esses contextos. É só
 * da API: a fila dos avisos aqui é a de quem produz, e quem a consome é o worker.
 */
@Module({
  imports: [producerQueue(PIX_KEY_NOTICES_QUEUE)],
  providers: [
    { provide: PIX_KEY_EMAILS, useClass: TemplatePixKeyEmails },
    { provide: PIX_KEY_NOTICE_SIGNAL, useClass: BullmqPixKeyNoticeSignal },
    PixKeyNoticeSealer,
    PixKeyDropNotices,
    { provide: SYSTEM_PIX_KEY_DROP, useClass: PrismaSystemPixKeyDrop },
    { provide: LEAVING_OWNER_PIX_KEY_DROP, useClass: PrismaLeavingOwnerPixKeyDrop },
    DropPixKeyBySystem,
    DropLeavingOwnerPixKey,
  ],
  exports: [DropPixKeyBySystem, DropLeavingOwnerPixKey],
})
export class PixKeyDropModule {}
