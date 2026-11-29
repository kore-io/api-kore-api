import { Inject, Injectable } from '@nestjs/common';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { buildBrCode } from '@/shared/kernel/pix/br-code';
import { SiteNotFoundError } from '@/modules/site/domain/site.errors';
import { isValidSlugFormat } from '@/modules/access/domain/weddings/wedding-signup';
import {
  PIX_QR_RENDERER,
  type PixQrRenderer,
} from '@/modules/gifts/application/ports/pix-qr-renderer.port';
import {
  PIX_CODE_VOLUME,
  type PixCodeVolume,
} from '@/modules/gifts/application/ports/pix-code-volume.port';
import {
  SITE_PIX_CODE_READER,
  type SitePixCodeReader,
} from '@/modules/gifts/application/ports/site-pix-code.reader.port';
import { codeAmount } from '@/modules/gifts/domain/pix-code';
import {
  GiftFieldsInvalidError,
  GiftNotFoundError,
  PixKeyUnavailableError,
} from '@/modules/gifts/domain/gifts.errors';

export interface GiftPixCode {
  amountCents: number;
  holderName: string;
  copyPaste: string;
  qrSvg: string;
}

/**
 * GET /v1/sites/{slug}/gifts/{giftId}/pix-code (Presentes no site RN06 a RN09):
 * o copia e cola e o QR com o valor, gerados na hora e não guardados, só com o
 * site no ar (também no rascunho a resposta é SITE_NOT_FOUND, para o código não
 * revelar o endereço). Nada é gravado, e a chave não vai a log nenhum. Cada
 * código entregue entra na conta do dia do casamento.
 */
@Injectable()
export class GetGiftPixCode {
  constructor(
    @Inject(SITE_PIX_CODE_READER) private readonly reader: SitePixCodeReader,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
    @Inject(PIX_QR_RENDERER) private readonly renderer: PixQrRenderer,
    @Inject(PIX_CODE_VOLUME) private readonly volume: PixCodeVolume,
  ) {}

  async execute({
    slug,
    giftId,
    requestedAmount,
    now,
  }: {
    slug: string;
    giftId: string;
    requestedAmount: string | undefined;
    now: Date;
  }): Promise<GiftPixCode> {
    // Fora do formato não existe, e não vai ao banco (decisão 394).
    if (!isValidSlugFormat({ slug })) throw new SiteNotFoundError();
    const payload = await this.reader.payload({ slug, giftId, now });
    if (!payload) throw new SiteNotFoundError();
    const { weddingId, timezone, gift, key } = payload;
    if (!gift) throw new GiftNotFoundError();
    if (!key) throw new PixKeyUnavailableError();
    const amount = codeAmount({ gift, requested: requestedAmount });
    if (!amount.ok)
      throw new GiftFieldsInvalidError([
        { path: 'amountCents', code: amount.code, params: amount.params },
      ]);

    const copyPaste = buildBrCode({
      key: await this.cipher.decrypt({
        ciphertext: key.keyEncrypted,
        context: { table: 'pix_keys', column: 'key_encrypted', weddingId },
      }),
      holderName: key.holderName,
      city: key.city,
      amountCents: amount.amountCents,
    });
    const qrSvg = await this.renderer.svg({ payload: copyPaste });
    await this.volume.count({ weddingId, timezone, now });
    return { amountCents: amount.amountCents, holderName: key.holderName, copyPaste, qrSvg };
  }
}
