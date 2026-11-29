import type { GiftKind, GiftValues } from '@/modules/gifts/domain/gift';

/** Um presente fora da lixeira. */
export interface GiftRow {
  id: string;
  kind: GiftKind;
  title: string;
  description: string | null;
  imageId: string | null;
  amountCents: number | null;
  suggestedAmountsCents: number[] | null;
  position: number;
  closedAt: Date | null;
  /** Algum presente informado não desfeito, também os ocultos (RN07). */
  hasDeclarations: boolean;
}

export interface TrashedGift {
  id: string;
  title: string;
  closedAt: Date | null;
  deletedAt: Date;
}

export type GiftData = GiftValues & {
  title: string;
  description: string | null;
  imageId: string | null;
};

/**
 * A lista na transação da requisição, com a RLS. Quem escreve toma antes o lock
 * das imagens do casamento (o do `Wedding`), que serializa o limite, a ordem e o
 * "em uso" das fotos (RN02, RN03 e RN05).
 */
export interface GiftStore {
  /** Fora da lixeira, por posição, com os encerrados. */
  list(input: { weddingId: string }): Promise<GiftRow[]>;
  find(input: { weddingId: string; giftId: string }): Promise<GiftRow | null>;
  /** A maior posição já usada, também por quem está na lixeira; 0 sem presente. */
  lastPosition(input: { weddingId: string }): Promise<number>;
  create(
    input: { id: string; weddingId: string; position: number; now: Date } & { data: GiftData },
  ): Promise<void>;
  update(input: { weddingId: string; giftId: string; data: GiftData; now: Date }): Promise<void>;
  setClosed(input: {
    weddingId: string;
    giftId: string;
    closedAt: Date | null;
    now: Date;
  }): Promise<void>;
  /** Para a lixeira; os informados ficam (RN07). */
  setDeleted(input: {
    weddingId: string;
    giftId: string;
    deletedAt: Date | null;
    now: Date;
  }): Promise<void>;
  /** Na lixeira, do mais novo ao mais antigo. */
  listTrashed(input: { weddingId: string }): Promise<TrashedGift[]>;
  countListed(input: { weddingId: string }): Promise<number>;
  setPosition(input: {
    weddingId: string;
    giftId: string;
    position: number;
    now: Date;
  }): Promise<void>;
}

export const GIFT_STORE = Symbol('GiftStore');
