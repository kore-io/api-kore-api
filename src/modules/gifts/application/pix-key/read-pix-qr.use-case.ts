import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { WeddingScope } from '@/modules/access/application/services/wedding-scope.service';
import { parseBrCode } from '@/shared/kernel/pix/br-code';
import { detectPixKey, type PixKeyType } from '@/shared/kernel/pix/pix-key';
import { cleanLine } from '@/shared/kernel/text/clean-line';
import {
  PIX_QR_IMAGE_READER,
  type PixQrImageReader,
} from '@/modules/gifts/application/ports/pix-qr-image-reader.port';
import {
  PixQrDynamicError,
  PixQrFileTypeError,
  PixQrInvalidError,
  PixQrMissingError,
  PixQrUnreadableError,
} from '@/modules/gifts/domain/gifts.errors';
import { isSupportedQrImage } from '@/modules/gifts/domain/pix-key-data';

export interface ReadPixKey {
  keyType: PixKeyType;
  key: string;
  holderName: string;
  city: string;
}

/**
 * Preencher a chave pelo QR (Chave Pix do casal RN03): a imagem ou o copia e
 * cola é lido e devolvido, e nada é gravado. A permissão é conferida numa
 * transação curta; a leitura da imagem fica fora dela.
 */
@Injectable()
export class ReadPixQr {
  constructor(
    private readonly scope: WeddingScope,
    private readonly authorization: WeddingAuthorization,
    @Inject(PIX_QR_IMAGE_READER) private readonly reader: PixQrImageReader,
  ) {}

  async execute({
    userId,
    weddingId,
    image,
    copyPaste,
  }: {
    userId: string;
    weddingId: string;
    image?: Buffer;
    copyPaste?: string;
  }): Promise<ReadPixKey> {
    await this.scope.run({
      userId,
      weddingId,
      work: () => this.authorization.require({ userId, weddingId, action: 'manage_pix_key' }),
    });
    const payload = image ? await this.textOf({ image }) : copyPaste;
    if (!payload) throw new PixQrMissingError();

    const parsed = parseBrCode({ payload });
    if (parsed.result === 'dynamic') throw new PixQrDynamicError();
    if (parsed.result === 'invalid') throw new PixQrInvalidError();
    const detected = detectPixKey({ value: parsed.key });
    if (!detected) throw new PixQrInvalidError();
    return {
      keyType: detected.type,
      key: detected.key,
      // O que vem de um QR de fora volta numa linha, sem caracteres invisíveis.
      holderName: cleanLine({ value: parsed.holderName }),
      city: cleanLine({ value: parsed.city }),
    };
  }

  private async textOf({ image }: { image: Buffer }): Promise<string> {
    if (!isSupportedQrImage({ content: image })) throw new PixQrFileTypeError();
    const text = await this.reader.read({ image });
    if (!text) throw new PixQrUnreadableError();
    return text;
  }
}
