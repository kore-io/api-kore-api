import { GIFT_AMOUNT_MAX_CENTS, GIFT_AMOUNT_MIN_CENTS } from '@/modules/gifts/domain/gift';

/** Acima disto no dia, o alerta `pix_code_flood` (Presentes no site RN08; decisão 375, T4). */
export const PIX_CODES_PER_WEDDING_PER_DAY = 300;

export type CodeAmount =
  | { ok: true; amountCents: number }
  | { ok: false; code: 'IS_NOT_EMPTY' | 'IS_INT' | 'MIN' | 'MAX'; params: Record<string, unknown> };

/**
 * O valor do código (RN06 e RN07): no item, o do presente, e o que veio no
 * pedido não vale; na cota, o pedido, em centavos inteiros, de R$ 1 a R$ 20.000.
 */
export function codeAmount({
  gift,
  requested,
}: {
  gift: { kind: 'item' | 'fund'; amountCents: number | null };
  requested: string | undefined;
}): CodeAmount {
  if (gift.kind === 'item') return { ok: true, amountCents: gift.amountCents! };
  if (requested === undefined || requested === '')
    return { ok: false, code: 'IS_NOT_EMPTY', params: {} };
  if (!/^\d{1,12}$/.test(requested)) return { ok: false, code: 'IS_INT', params: {} };
  const amountCents = Number(requested);
  if (amountCents < GIFT_AMOUNT_MIN_CENTS)
    return { ok: false, code: 'MIN', params: { min: GIFT_AMOUNT_MIN_CENTS } };
  if (amountCents > GIFT_AMOUNT_MAX_CENTS)
    return { ok: false, code: 'MAX', params: { max: GIFT_AMOUNT_MAX_CENTS } };
  return { ok: true, amountCents };
}
