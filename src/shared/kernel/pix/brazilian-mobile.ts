/** Os 67 códigos de área em uso no Brasil (Anatel). */
const AREA_CODES: ReadonlySet<string> = new Set(
  (
    '11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 ' +
    '51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 ' +
    '91 92 93 94 95 96 97 98 99'
  ).split(' '),
);
/** DDD, o 9 do celular e mais 8 dígitos. */
const NATIONAL_MOBILE = /^\d{2}9\d{8}$/;

/**
 * O celular da chave Pix em E.164 (Chave Pix do casal RN02; decisões 375, T2, e
 * 379): só o Brasil, com um DDD em uso e 9 dígitos. Aceita como a pessoa digita: com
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
  return NATIONAL_MOBILE.test(digits) && AREA_CODES.has(digits.slice(0, 2)) ? `+55${digits}` : null;
}

/** "(19) 9****-3310" (decisão 244(2)). Recebe o celular já normalizado. */
export function maskBrazilianMobile({ e164 }: { e164: string }): string {
  return `(${e164.slice(3, 5)}) ${e164.charAt(5)}****-${e164.slice(-4)}`;
}
