export interface EventStaffRow {
  id: string;
  userId: string | null;
  email: string;
  status: 'pending' | 'accepted';
  expiresAt: Date;
  acceptedAt: Date | null;
}

export interface EventStaffWedding {
  eventDate: Date | null;
  timezone: string | null;
  partners: { slot: number; displayName: string; userId: string | null }[];
}

/** O que a pessoa vê antes de aceitar, pelo hash do token. */
export interface EventStaffInvitation {
  id: string;
  weddingId: string;
  email: string;
  status: 'pending' | 'accepted';
  expiresAt: Date;
  revokedAt: Date | null;
  inviterName: string | null;
  inviterDeleted: boolean;
  eventDate: Date | null;
  timezone: string | null;
  city: string | null;
  state: string | null;
  partnerNames: string[];
}

export interface EventStaffAccount {
  email: string;
  name: string | null;
  termsVersion: string | null;
  confidentialityVersion: string | null;
}

export type EventStaffRevocation =
  'collaborator_left' | 'became_member' | 'replaced_by_new_invite' | null;

/** A equipe do evento, na transação da requisição (o convite também sem sessão). */
export interface EventStaffStore {
  /** A mesma trava dos vínculos e dos convites de acesso. */
  lockWedding(input: { weddingId: string }): Promise<void>;
  /** Um convite por vez de quem convida: a contagem do dia soma os casamentos. */
  lockSender(input: { userId: string }): Promise<void>;
  wedding(input: { weddingId: string }): Promise<EventStaffWedding>;
  /** Os acessos e convites não encerrados, do mais antigo ao mais novo. */
  list(input: { weddingId: string }): Promise<EventStaffRow[]>;
  /** Nome de quem entrou e de quem convidou, por acesso (decisão 417(6)). */
  names(input: {
    weddingId: string;
  }): Promise<
    Map<string, { name: string | null; invitedBy: string | null; invitedByAccountDeleted: boolean }>
  >;
  /**
   * O vínculo ativo de quem convidou, por acesso; sem entrada quando quem
   * convidou não tem mais vínculo no casamento (decisão 480(5)).
   */
  inviterMemberships(input: { weddingId: string }): Promise<Map<string, string>>;
  /** Os e-mails que a própria pessoa já convidou, os últimos 20 (RN03). */
  suggestions(): Promise<string[]>;
  accountName(input: { userId: string }): Promise<string | null>;
  memberHasEmail(input: { weddingId: string; email: string }): Promise<boolean>;
  sendsSince(input: { userId: string; since: Date }): Promise<number>;
  recordSend(input: { id: string; weddingId: string; userId: string; now: Date }): Promise<void>;
  insert(input: {
    id: string;
    weddingId: string;
    email: string;
    grantedByUserId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<void>;
  replaceToken(input: { id: string; tokenHash: string; expiresAt: Date; now: Date }): Promise<void>;
  revoke(input: { ids: readonly string[]; reason: EventStaffRevocation; now: Date }): Promise<void>;
  /** Os não encerrados que a pessoa convidou neste casamento (RN10). */
  idsInvitedBy(input: { weddingId: string; userId: string }): Promise<string[]>;
  /** Os não encerrados da própria pessoa, pelo usuário ou pelo e-mail (RN04). */
  idsOfPerson(input: { weddingId: string; userId: string; email: string }): Promise<string[]>;
  invitationByToken(input: { tokenHash: string }): Promise<EventStaffInvitation | null>;
  account(input: { userId: string }): Promise<EventStaffAccount | null>;
  isMember(input: { weddingId: string; userId: string }): Promise<boolean>;
  /** Grava o aceite dos textos, que é da pessoa (RN04 e RN13). */
  recordTerms(input: {
    userId: string;
    termsVersion: string | null;
    confidentialityVersion: string | null;
    now: Date;
  }): Promise<void>;
  /** Pela função do banco; nulo se o convite já não pode ser aceito. */
  accept(input: {
    tokenHash: string;
    now: Date;
  }): Promise<{ id: string; replaced: string[] } | null>;
}

export const EVENT_STAFF_STORE = Symbol('EventStaffStore');
