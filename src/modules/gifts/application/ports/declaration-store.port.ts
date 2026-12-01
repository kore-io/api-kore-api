/** Um aviso como o grupo o vê: sem a ocultação do casal (Presentes informados RN05). */
export interface PartyDeclaration {
  id: string;
  giftId: string | null;
  giftTitle: string;
  signedByGuestId: string | null;
  amountCents: number;
  message: string | null;
  createdAt: Date;
}

export interface PartySigner {
  id: string;
  name: string;
}

/** Na transação corrente: a do grupo (papel kore_party) ou a da prévia. */
export interface DeclarationStore {
  /** Trava os números do casamento e o grupo, nesta ordem (decisão 217); falso sem o grupo. */
  lockParty(input: { weddingId: string; partyId: string }): Promise<boolean>;

  /** Os convidados com nome do grupo, fora da lixeira e que não são vaga (RN03). */
  signers(input: { partyId: string }): Promise<PartySigner[]>;

  /** O último aviso não desfeito do grupo em cada presente (RN05). */
  latestByGift(input: { weddingId: string; partyId: string }): Promise<PartyDeclaration[]>;

  byIdempotencyKey(input: {
    weddingId: string;
    partyId: string;
    idempotencyKey: string;
  }): Promise<(PartyDeclaration & { requestHash: string }) | null>;

  /** Os avisos do grupo desde a hora dada, também os desfeitos (RN04). */
  countSince(input: { weddingId: string; partyId: string; since: Date }): Promise<number>;

  /** Na lista agora, para o grupo da transação (RN02); fora dela, nulo. */
  listedGift(input: {
    giftId: string;
    now: Date;
  }): Promise<{ title: string; hasKey: boolean } | null>;

  /** Falso quando a chave de idempotência já é de outro aviso do casamento. */
  create(input: {
    declaration: PartyDeclaration & {
      weddingId: string;
      partyId: string;
      giftId: string;
      idempotencyKey: string;
      requestHash: string;
    };
  }): Promise<boolean>;

  /** Marca o primeiro aviso do casamento (RN14); verdadeiro só nele. */
  markFirstDeclaration(input: { weddingId: string; now: Date }): Promise<boolean>;

  /** O aviso do grupo, ainda não desfeito. */
  active(input: {
    weddingId: string;
    partyId: string;
    declarationId: string;
  }): Promise<PartyDeclaration | null>;

  /** Falso quando outro pedido já desfez. */
  withdraw(input: { declarationId: string; now: Date }): Promise<boolean>;

  /** O aviso na central das pessoas donas, na transação do grupo (RN10); quem recebeu. */
  notify(input: { declarationId: string; notificationIds: string[] }): Promise<string[]>;

  /** Tira da central o aviso desfeito (RN05 e RN10). */
  forgetNotification(input: { declarationId: string }): Promise<void>;
}

export const DECLARATION_STORE = Symbol('DeclarationStore');
