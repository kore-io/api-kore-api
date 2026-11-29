import { Injectable } from '@nestjs/common';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { Semaphore } from '@/shared/kernel/concurrency/semaphore';
import type { PixQrImageReader } from '@/modules/gifts/application/ports/pix-qr-image-reader.port';

/** Cerca de 25 milhões de pixels: acima disso a imagem nem é decodificada (RN03). */
const MAX_INPUT_PIXELS = 25_000_000;
/**
 * O lado maior antes de procurar o QR (RN03). A segunda tentativa, menor, ajuda
 * a foto de tela, em que os módulos grandes com ruído atrapalham a leitura.
 */
const SIDES = [1600, 800] as const;
const RESIZE_TIMEOUT_SECONDS = 5;
/** O teto de cada procura pelo QR: uma foto comum leva menos de 1 s. */
const SEARCH_TIMEOUT_MS = 3000;
/** No máximo 2 leituras por instância, em fila: cada uma ocupa um núcleo. */
const MAX_CONCURRENT = 2;
/** O teto de memória da thread: sem ele, ela poderia crescer até o limite do processo. */
const WORKER_MAX_HEAP_MB = 256;

/** O corpo da thread: o jsQR sobre os pixels, e o texto de volta. */
const SEARCH_SOURCE = `
  const { parentPort, workerData } = require('node:worker_threads');
  const library = require(workerData.library);
  const jsQR = library.default || library;
  const found = jsQR(new Uint8ClampedArray(workerData.pixels), workerData.width, workerData.height);
  // Os bytes como UTF-8: o nome de um banco pode vir acentuado.
  parentPort.postMessage(found ? Buffer.from(found.binaryData).toString('utf8') : null);
`;

/**
 * A imagem é reduzida pelo sharp e lida pelo jsQR (decisão 375, D6). A procura
 * roda numa thread própria: o jsQR é JavaScript puro, e uma imagem de ruído o
 * prende por segundos, o que pararia a API inteira; passado o tempo, a thread é
 * encerrada (RN03, tempo limite na decodificação).
 */
@Injectable()
export class JsqrPixQrImageReader implements PixQrImageReader {
  private readonly slots = new Semaphore(MAX_CONCURRENT);
  protected readonly searchTimeoutMs: number = SEARCH_TIMEOUT_MS;

  read({ image }: { image: Buffer }): Promise<string | null> {
    return this.slots.run(async () => {
      try {
        for (const side of SIDES) {
          const text = await this.search(await this.pixels({ image, side }));
          if (text) return text;
        }
        return null;
      } catch {
        // Arquivo corrompido, pixels demais ou tempo esgotado no sharp.
        return null;
      }
    });
  }

  private async pixels({ image, side }: { image: Buffer; side: number }) {
    const { data, info } = await sharp(image, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .flatten({ background: '#ffffff' })
      .toColorspace('srgb')
      .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .timeout({ seconds: RESIZE_TIMEOUT_SECONDS })
      .toBuffer({ resolveWithObject: true });
    // Uma cópia com o buffer só dela, que passa para a thread sem copiar de novo.
    return { pixels: new Uint8Array(data), width: info.width, height: info.height };
  }

  /** O texto do QR, ou nulo se não achou, falhou ou passou do tempo. */
  private search({
    pixels,
    width,
    height,
  }: {
    pixels: Uint8Array<ArrayBuffer>;
    width: number;
    height: number;
  }): Promise<string | null> {
    return new Promise((resolve) => {
      const worker = new Worker(SEARCH_SOURCE, {
        eval: true,
        // Sem as opções do processo (inspeção, --env-file): a thread só procura o QR.
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: WORKER_MAX_HEAP_MB },
        workerData: { library: require.resolve('jsqr'), pixels: pixels.buffer, width, height },
        transferList: [pixels.buffer],
      });
      const finish = (text: string | null) => {
        clearTimeout(timer);
        void worker.terminate();
        resolve(text);
      };
      const timer = setTimeout(() => finish(null), this.searchTimeoutMs);
      worker.once('message', (text: string | null) => finish(text));
      worker.once('error', () => finish(null));
      // Saiu sem responder (sem memória, por exemplo); depois da resposta não tem efeito.
      worker.once('exit', () => finish(null));
    });
  }
}
