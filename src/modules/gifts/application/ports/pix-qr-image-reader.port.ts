/**
 * Lê o texto de um QR numa imagem, em memória, sem guardá-la (Chave Pix do casal
 * RN03). Nulo quando não há QR legível, a imagem é grande demais em pixels ou a
 * decodificação passa do tempo.
 */
export interface PixQrImageReader {
  read(input: { image: Buffer }): Promise<string | null>;
}

export const PIX_QR_IMAGE_READER = Symbol('PixQrImageReader');
