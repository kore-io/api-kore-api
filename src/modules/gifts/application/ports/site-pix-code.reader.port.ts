/** O que o código de um presente precisa, numa leitura (Presentes no site RN07). */
export interface SitePixCodePayload {
  weddingId: string;
  timezone: string | null;
  /** Nulo quando o presente não está na lista (fechado, removido ou seção desligada). */
  gift: { kind: 'item' | 'fund'; amountCents: number | null } | null;
  /** A chave em vigor, cifrada; nula sem chave. */
  key: { keyEncrypted: string; holderName: string; city: string } | null;
}

export interface SitePixCodeReader {
  /** Nulo fora do ar, no rascunho ou no endereço que não existe. */
  payload(input: { slug: string; giftId: string; now: Date }): Promise<SitePixCodePayload | null>;
}

export const SITE_PIX_CODE_READER = Symbol('SitePixCodeReader');
