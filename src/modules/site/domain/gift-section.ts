/** Sem chave, o aviso e nenhum cartão; com a chave, a lista (Presentes no site RN02). */
export const GIFT_SECTION_STATES = ['no_key', 'available'] as const;
export type GiftSectionState = (typeof GIFT_SECTION_STATES)[number];

/**
 * Quando a seção Presentes aparece no site (RN01 e RN02): só ligada; sem chave
 * Pix em vigor, aparece com o aviso, mesmo sem presente nenhum; com chave, só
 * com presente na lista. Nulo: a seção não existe e a lista não é servida.
 */
export function giftSectionState({
  enabled,
  hasKey,
  items,
}: {
  enabled: boolean;
  hasKey: boolean;
  items: readonly unknown[];
}): GiftSectionState | null {
  if (!enabled) return null;
  if (!hasKey) return 'no_key';
  return items.length > 0 ? 'available' : null;
}
