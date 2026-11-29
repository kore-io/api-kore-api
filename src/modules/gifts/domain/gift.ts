/** Os limites do presente e da lista (Lista de presentes RN01 e RN03; decisão 380). */
export const GIFT_TITLE_MAX = 80;
export const GIFT_DESCRIPTION_MAX = 500;
export const GIFT_AMOUNT_MIN_CENTS = 100;
export const GIFT_AMOUNT_MAX_CENTS = 2_000_000;
export const GIFT_SUGGESTIONS_MAX = 4;
/** Contam os presentes fora da lixeira, também os encerrados (RN03). */
export const GIFTS_PER_WEDDING_MAX = 100;

export const GIFT_KINDS = ['item', 'fund'] as const;
export type GiftKind = (typeof GIFT_KINDS)[number];

export interface GiftIssue {
  path: 'amountCents' | 'suggestedAmountsCents';
  code: 'IS_NOT_EMPTY' | 'IS_EMPTY' | 'ARRAY_MIN_SIZE' | 'IS_INT' | 'MIN' | 'MAX';
  params: Record<string, unknown>;
}

/** Os valores que o tipo guarda: o item, o valor; a cota, as sugestões. */
export type GiftValues =
  | { kind: 'item'; amountCents: number; suggestedAmountsCents: null }
  | { kind: 'fund'; amountCents: null; suggestedAmountsCents: number[] };

/**
 * Item tem valor; cota, de 1 a 4 sugestões, em ordem crescente (RN01). O campo
 * do outro tipo é recusado. A faixa de cada valor e a repetição vêm validadas.
 */
export function giftValues({
  kind,
  amountCents,
  suggestedAmountsCents,
}: {
  kind: GiftKind;
  amountCents: number | null;
  suggestedAmountsCents: readonly number[] | null;
}): { ok: true; values: GiftValues } | { ok: false; issues: GiftIssue[] } {
  const suggested = suggestedAmountsCents ?? [];
  const issues: GiftIssue[] = [];
  if (kind === 'item') {
    if (amountCents === null)
      issues.push({ path: 'amountCents', code: 'IS_NOT_EMPTY', params: {} });
    if (suggested.length > 0)
      issues.push({ path: 'suggestedAmountsCents', code: 'IS_EMPTY', params: {} });
    return issues.length > 0 || amountCents === null
      ? { ok: false, issues }
      : { ok: true, values: { kind, amountCents, suggestedAmountsCents: null } };
  }
  if (amountCents !== null) issues.push({ path: 'amountCents', code: 'IS_EMPTY', params: {} });
  if (suggested.length === 0)
    issues.push({ path: 'suggestedAmountsCents', code: 'ARRAY_MIN_SIZE', params: { min: 1 } });
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    values: {
      kind,
      amountCents: null,
      suggestedAmountsCents: [...suggested].sort((a, b) => a - b),
    },
  };
}

/**
 * Subir ou Descer (RN05): o vizinho aberto e fora da lixeira acima ou abaixo,
 * na lista em ordem de posição; no primeiro ou no último, nenhum.
 */
export function moveNeighbor<T extends { id: string; closedAt: Date | null }>({
  listed,
  id,
  direction,
}: {
  listed: readonly T[];
  id: string;
  direction: 'up' | 'down';
}): T | null {
  const open = listed.filter((gift) => gift.closedAt === null);
  const index = open.findIndex((gift) => gift.id === id);
  if (index < 0) return null;
  return open[index + (direction === 'up' ? -1 : 1)] ?? null;
}
