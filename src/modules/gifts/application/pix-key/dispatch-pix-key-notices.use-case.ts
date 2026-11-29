import { Inject, Injectable, Logger } from '@nestjs/common';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import {
  PIX_KEY_NOTICE_OUTBOX,
  type PixKeyNoticeOutbox,
} from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { pixKeyNoticeContext } from '@/modules/gifts/application/pix-key/pix-key-notice-sealer.service';

/** A etiqueta do aviso na fila de e-mail, para saber se saiu ou se ela desistiu. */
export const PIX_KEY_NOTICE_EMAIL_TAG = 'pix_key_notice';
/** Sem notícia do envio depois disto, o aviso volta à fila (que tenta por menos de 1 minuto). */
export const PIX_KEY_NOTICE_REQUEUE_MS = 5 * 60_000;
/** Parado há mais que isto, abre o alerta do Admin (decisão 389). */
export const PIX_KEY_NOTICE_STUCK_MS = 15 * 60_000;

const logger = new Logger('PixKeyNotices');

/**
 * A saída dos avisos da chave do casal (decisão 389): entrega à fila de e-mail o
 * que espera, até o envio ser aceito, e alerta o que está parado há 15 minutos.
 */
@Injectable()
export class DispatchPixKeyNotices {
  constructor(
    @Inject(PIX_KEY_NOTICE_OUTBOX) private readonly notices: PixKeyNoticeOutbox,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
    @Inject(EMAIL_OUTBOX) private readonly email: EmailOutbox,
  ) {}

  async execute({ now, weddingId }: { now: Date; weddingId?: string }): Promise<{
    queued: number;
    alerted: number;
  }> {
    // Antes de enviar: o alerta não depende de a fila responder.
    const alerted = await this.notices.alertStuck({
      now,
      createdBefore: new Date(now.getTime() - PIX_KEY_NOTICE_STUCK_MS),
      weddingId,
    });
    const claimed = await this.notices.claim({
      now,
      staleBefore: new Date(now.getTime() - PIX_KEY_NOTICE_REQUEUE_MS),
      weddingId,
    });
    let queued = 0;
    for (const notice of claimed) {
      try {
        const message = JSON.parse(
          await this.cipher.decrypt({
            ciphertext: notice.messageEncrypted,
            context: pixKeyNoticeContext({ weddingId: notice.weddingId }),
          }),
        ) as EmailMessage;
        await this.email.enqueue({
          message,
          priority: 'default',
          tag: { kind: PIX_KEY_NOTICE_EMAIL_TAG, data: { noticeId: notice.id } },
        });
        queued += 1;
      } catch (error) {
        // Só o tipo do erro: a mensagem pode trazer o destinatário.
        logger.warn(`Aviso ${notice.id} não saiu (${(error as Error).name}).`);
        await this.notices.release({ id: notice.id });
      }
    }
    return { queued, alerted };
  }
}
