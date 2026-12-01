/** Um presente informado na visão de todos os vínculos (Presentes informados RN08). */
export interface DeclaredGiftRow {
  id: string;
  /** Nulo quando o presente já foi apagado. */
  giftId: string | null;
  /** O título no momento do aviso. */
  giftTitle: string;
  /** Nulo no grupo expurgado ("Grupo removido", RN13). */
  partyName: string | null;
  createdAt: Date;
}

/** O que só o casal (e o Admin no Ver como o casal) vê (RN08). */
export interface DeclaredGiftDetails {
  /** Nulo quando quem assinou foi expurgado ("Pessoa removida", RN13). */
  signerName: string | null;
  amountCents: number;
  message: string | null;
}

/**
 * Como os detalhes são lidos: não são; pelas colunas, com a RLS do vínculo; ou
 * pela função, na sessão de um Admin (decisão 385).
 */
export type DetailsAccess = 'none' | 'member' | 'support_admin';

export interface DeclaredGiftCursor {
  createdAt: Date;
  id: string;
}

/** Na transação do vínculo (ou da sessão de suporte); nunca os desfeitos. */
export interface DeclaredGiftReader {
  /** Do mais novo para o mais antigo; os ativos ou os ocultos (RN06 e RN07). */
  list(input: {
    weddingId: string;
    hidden: boolean;
    giftId: string | null;
    after: DeclaredGiftCursor | null;
    limit: number | null;
    details: DetailsAccess;
  }): Promise<(DeclaredGiftRow & { details: DeclaredGiftDetails | null })[]>;

  /** Os presentes dos avisos da visão, para o filtro (RN06): o título mais novo de cada. */
  giftOptions(input: {
    weddingId: string;
    hidden: boolean;
  }): Promise<{ giftId: string; title: string }[]>;

  supportSessionIsAdmin(): Promise<boolean>;

  /** O slug, para o nome do arquivo, e o fuso das datas (RN09). */
  wedding(input: {
    weddingId: string;
  }): Promise<{ slug: string | null; timezone: string | null } | null>;

  /** Nulo quando o aviso não existe ou foi desfeito. */
  hidden(input: { weddingId: string; declarationId: string }): Promise<boolean | null>;

  /** Falso quando nada mudou: o aviso já estava assim ou foi desfeito nesse meio-tempo. */
  setHidden(input: {
    weddingId: string;
    declarationId: string;
    hiddenByUserId: string | null;
    hiddenAt: Date | null;
    now: Date;
  }): Promise<boolean>;
}

export const DECLARED_GIFT_READER = Symbol('DeclaredGiftReader');

export interface DeclaredGiftsFile {
  /** O .xlsx do casal (RN09), toda célula como texto. */
  render(input: {
    rows: readonly (DeclaredGiftRow & { details: DeclaredGiftDetails | null })[];
    timezone: string;
  }): Promise<Buffer>;
}

export const DECLARED_GIFTS_FILE = Symbol('DeclaredGiftsFile');
