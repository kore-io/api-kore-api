/** Os limites do nome do titular e da cidade da chave do casal (Chave Pix do casal RN02; decisão 381). */
export const PIX_HOLDER_NAME_MAX = 80;
export const PIX_CITY_MAX = 60;

/** O arquivo da imagem do QR: até 4 MB (RN03). */
export const PIX_QR_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

/** JPEG, PNG ou WebP, pelos bytes do arquivo e não pelo Content-Type (RN03). */
export function isSupportedQrImage({ content }: { content: Buffer }): boolean {
  return (
    content.subarray(0, 3).equals(JPEG_SIGNATURE) ||
    content.subarray(0, 8).equals(PNG_SIGNATURE) ||
    (content.toString('latin1', 0, 4) === 'RIFF' && content.toString('latin1', 8, 12) === 'WEBP')
  );
}
