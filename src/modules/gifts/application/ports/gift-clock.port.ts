/**
 * O relógio das rotas dos presentes no site (Presentes no site RN07 e RN08;
 * Presentes informados RN04): a chave em vigor, o dia da conta e a hora do
 * limite. Trocado no teste, para nenhum prazo depender do relógio real.
 */
export interface GiftClock {
  now(): Date;
}

export const GIFT_CLOCK = Symbol('GiftClock');

export const systemGiftClock: GiftClock = { now: () => new Date() };
