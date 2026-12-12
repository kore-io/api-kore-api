/** Quem salvou o texto e o casamento, na transação da requisição (RLS). */
export interface PixLikeTextContext {
  /** A troca do e-mail de acesso pelo suporte (a trava de 48 h). */
  accessEmailChangedAt: Date | null;
  actorFirstName: string | null;
  /** Nulo antes de o casamento ter endereço. */
  slug: string | null;
}

export interface PixLikeTextStore {
  context(input: { weddingId: string; userId: string }): Promise<PixLikeTextContext>;
}

export const PIX_LIKE_TEXT_STORE = Symbol('PixLikeTextStore');
