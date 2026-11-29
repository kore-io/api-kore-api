import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { JsqrPixQrImageReader } from './jsqr-pix-qr-image-reader';

/** Ruído preto e branco, o pior caso da procura pelo QR (vários segundos). */
function noise(side: number): Promise<Buffer> {
  const random = randomBytes(side * side);
  const gray = Buffer.from(random.map((byte) => (byte > 127 ? 255 : 0)));
  return sharp(gray, { raw: { width: side, height: side, channels: 1 } })
    .png()
    .toBuffer();
}

describe('Leitura do QR numa thread (Chave Pix do casal RN03)', () => {
  it('RN03 - lê o texto do QR, com os acentos em UTF-8', async () => {
    const image = await QRCode.toBuffer('Pix de São João', { errorCorrectionLevel: 'M' });

    await expect(new JsqrPixQrImageReader().read({ image })).resolves.toBe('Pix de São João');
  });

  it('RN03 - passado o tempo limite, a procura é encerrada e a imagem é ilegível', async () => {
    class Impatient extends JsqrPixQrImageReader {
      protected override readonly searchTimeoutMs = 100;
    }
    const image = await noise(1600);
    let ticks = 0;
    const clock = setInterval(() => (ticks += 1), 10);

    const started = Date.now();
    const read = await new Impatient().read({ image });
    clearInterval(clock);

    expect(read).toBeNull();
    // Duas tentativas de 100 ms, longe dos segundos que o ruído leva.
    expect(Date.now() - started).toBeLessThan(3000);
    // O processo seguiu atendendo enquanto a thread procurava.
    expect(ticks).toBeGreaterThan(5);
  });
});
