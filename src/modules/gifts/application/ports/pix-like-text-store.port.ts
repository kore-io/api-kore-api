/** Quem salvou o texto e o casamento, na transação da requisição (RLS). */
export interface PixLikeTextContext {
  /** A troca do e-mail de acesso pelo suporte (a trava de 48 h). */
  accessEmailChangedAt: Date | null;
  actorFirstName: string | null;
  /** Nulo antes de o casamento ter endereço. */
  slug: string | null;
  /** O endereço antigo de quem salvou, enquanto o Cancelar da troca valer; senão nulo. */
  openOldEmail: string | null;
}

export interface PixLikeTextStore {
  context(input: { weddingId: string; userId: string; now: Date }): Promise<PixLikeTextContext>;
}

export const PIX_LIKE_TEXT_STORE = Symbol('PixLikeTextStore');
