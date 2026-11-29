/** Um presente na lista do site (Presentes no site RN04): sem nada da chave (RN09). */
export interface PublicGiftItem {
  id: string;
  kind: 'item' | 'fund';
  title: string;
  description: string | null;
  amountCents: number | null;
  suggestedAmountsCents: number[] | null;
  /** A foto pronta; nula, a padrão do tema. */
  image: { storageKey: string; thumbKey: string; width: number; height: number } | null;
}

export interface PublicGiftList {
  enabled: boolean;
  title: string | null;
  /** Há chave Pix em vigor (Chave Pix do casal RN07). */
  hasKey: boolean;
  /** Os abertos, fora da lixeira, na ordem; vazio sem a seção ligada ou sem chave. */
  items: PublicGiftItem[];
}

export interface PublicGiftsReader {
  /** Com o site no ar, numa leitura; fora dele, nulo. */
  forSite(input: { weddingId: string; now: Date }): Promise<PublicGiftList | null>;
  /** Na transação da prévia (com a RLS), também no rascunho. */
  forPreview(input: { weddingId: string; now: Date }): Promise<PublicGiftList | null>;
}

export const PUBLIC_GIFTS_READER = Symbol('PublicGiftsReader');
