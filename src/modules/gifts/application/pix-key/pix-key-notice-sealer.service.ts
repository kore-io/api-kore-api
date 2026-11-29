import { Inject, Injectable } from '@nestjs/common';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  PIX_KEY_EMAILS,
  type PixKeyEmails,
  type PixKeyNotice,
} from '@/modules/gifts/application/ports/pix-key-emails.port';
import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';

/** Onde a mensagem mora, para um valor copiado não decifrar em outro lugar. */
export const pixKeyNoticeContext = ({ weddingId }: { weddingId: string }) => ({
  table: 'pix_key_notices',
  column: 'message_encrypted',
  weddingId,
});

/**
 * Monta o e-mail e o cifra para a caixa de saída (decisão 389): a mensagem leva
 * os links com token, que no banco não ficam abertos (RN10).
 */
@Injectable()
export class PixKeyNoticeSealer {
  constructor(
    @Inject(PIX_KEY_EMAILS) private readonly emails: PixKeyEmails,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
  ) {}

  async seal({
    weddingId,
    recipientUserId,
    notice,
    now,
  }: {
    weddingId: string;
    recipientUserId: string;
    notice: PixKeyNotice;
    now: Date;
  }): Promise<PixKeyNoticeRow> {
    return {
      id: uuidV7({ now: now.getTime() }),
      createdAt: now,
      weddingId,
      recipientUserId,
      kind: notice.email,
      messageEncrypted: await this.cipher.encrypt({
        plaintext: JSON.stringify(this.emails.compose({ notice })),
        context: pixKeyNoticeContext({ weddingId }),
      }),
    };
  }
}
