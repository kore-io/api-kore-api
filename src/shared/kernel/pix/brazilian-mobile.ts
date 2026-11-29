/** DDD sem zero, o 9 do celular e mais 8 dígitos. */
const NATIONAL_MOBILE = /^[1-9]{2}9\d{8}$/;

/**
 * O celular da chave Pix em E.164 (Chave Pix do casal RN02; decisões 375, T2, e
 * 379): só o Brasil, com DDD e 9 dígitos. Aceita como a pessoa digita: com
 * pontuação, com "+55", com o 55 sem "+" ou com o zero antes do DDD. Telefone
 * de outro país e fixo são recusados (nulo).
 */
export function normalizeBrazilianMobile({ value }: { value: string }): string | null {
  const text = value.trim();
  let digits = text.replace(/\D/g, '');
  if (text.startsWith('+')) {
    if (!digits.startsWith('55')) return null;
    digits = digits.slice(2);
  } else {
    if (digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 13 && digits.startsWith('55')) digits = digits.slice(2);
  }
  return NATIONAL_MOBILE.test(digits) ? `+55${digits}` : null;
}

/** "(19) 9****-3310" (decisão 244(2)). Recebe o celular já normalizado. */
export function maskBrazilianMobile({ e164 }: { e164: string }): string {
  return `(${e164.slice(3, 5)}) ${e164.charAt(5)}****-${e164.slice(-4)}`;
}
