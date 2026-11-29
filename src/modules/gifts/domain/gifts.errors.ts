/** A leitura do QR (Chave Pix do casal RN03). Nenhum erro leva a chave nem o código. */
export class PixQrFileTypeError extends Error {
  override name = 'PixQrFileTypeError';
}

export class PixQrMissingError extends Error {
  override name = 'PixQrMissingError';
}

/** A imagem não tem um QR que se leia (decisão 381(9)). */
export class PixQrUnreadableError extends Error {
  override name = 'PixQrUnreadableError';
}

/** QR de cobrança de um prestador, sem a chave. */
export class PixQrDynamicError extends Error {
  override name = 'PixQrDynamicError';
}

/** O que não é um Pix. */
export class PixQrInvalidError extends Error {
  override name = 'PixQrInvalidError';
}
