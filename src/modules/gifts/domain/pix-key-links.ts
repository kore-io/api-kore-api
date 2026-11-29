/** O link de confirmação vale 30 minutos (Chave Pix do casal RN06 e RN07). */
export const PIX_KEY_LINK_MS = 30 * 60_000;

/** As rotas do app nos e-mails (decisão 381(11)). */
export const PIX_KEY_CONFIRM_PATH = '/chave-pix/confirmar';
export const PIX_KEY_CANCEL_PATH = '/cancelar-troca-pix';
export const PIX_KEY_SCREEN_PATH = '/app/presentes/chave-pix';

/**
 * O casamento e o token vão no fragmento, que não chega ao servidor nem ao log
 * (decisão 382, D3; RN10).
 */
export function pixKeyConfirmUrl({
  appUrl,
  weddingId,
  token,
}: {
  appUrl: string;
  weddingId: string;
  token: string;
}): string {
  const fragment = new URLSearchParams({ w: weddingId, t: token });
  return `${appUrl}${PIX_KEY_CONFIRM_PATH}#${fragment.toString()}`;
}

/**
 * O cancelar sem login (RN10). O do cadastro leva o tipo, para a página saber o
 * texto sem ler dado do casamento (decisão 383(1)).
 */
export function pixKeyCancelUrl({
  appUrl,
  token,
  firstKey,
}: {
  appUrl: string;
  token: string;
  firstKey: boolean;
}): string {
  const fragment = new URLSearchParams({ t: token, ...(firstKey ? { p: 'cadastro' } : {}) });
  return `${appUrl}${PIX_KEY_CANCEL_PATH}#${fragment.toString()}`;
}
