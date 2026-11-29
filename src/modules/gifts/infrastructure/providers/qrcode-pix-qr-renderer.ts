import { Injectable } from '@nestjs/common';
import QRCode from 'qrcode';
import type { PixQrRenderer } from '@/modules/gifts/application/ports/pix-qr-renderer.port';

/** Com a biblioteca `qrcode`, sobre fundo branco (legível também no site escuro). */
@Injectable()
export class QrcodePixQrRenderer implements PixQrRenderer {
  svg({ payload }: { payload: string }): Promise<string> {
    return QRCode.toString(payload, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 4,
      color: { dark: '#000000', light: '#ffffff' },
    });
  }
}
