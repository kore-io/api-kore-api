import type {
  CheckInListKey,
  CheckInListKind,
  CheckInWedding,
} from '@/modules/event-day/domain/check-in';

type RsvpStatus = 'pending' | 'confirmed' | 'declined';

/** Só o que a equipe pode ver (Equipe do evento RN06): nenhum contato. */
export interface CheckedInBy {
  name: string | null;
  accountDeleted: boolean;
}

export interface CheckInGuestRow {
  id: string;
  name: string | null;
  isPlusOne: boolean;
  rsvpStatus: RsvpStatus;
  table: { id: string; name: string } | null;
  checkedInAt: Date | null;
  checkedInByUserId: string | null;
}

export interface CheckInPartyRow {
  partyId: string;
  partyName: string;
  guests: CheckInGuestRow[];
}

export interface CheckInSearchRow {
  guestId: string;
  partyId: string;
  name: string | null;
  partyName: string;
  rsvpStatus: RsvpStatus;
  tableName: string | null;
  checkedInAt: Date | null;
}

export interface CheckInArrivalRow {
  id: string;
  partyId: string;
  checkedInAt: Date | null;
  checkedInByUserId: string | null;
}

export interface CheckInScore {
  confirmedArrived: number;
  confirmedTotal: number;
  /** Pendentes, recusados e vagas sem nome que chegaram (decisão 407(4)). */
  unconfirmedArrived: number;
  /** Muda a cada gravação em convidado, grupo ou mesa (decisão 417(3)). */
  revision: string;
}

export interface CheckInListRow {
  person: CheckInSearchRow;
  /** Onde a próxima página começa, se esta pessoa for a última. */
  key: CheckInListKey;
}

/** O Check-in, na transação da requisição: de quem tem vínculo, da equipe ou do suporte. */
export interface CheckInStore {
  wedding(input: { weddingId: string }): Promise<CheckInWedding & { slug: string | null }>;
  /** O placar e a revisão, numa consulta só. */
  score(input: { weddingId: string }): Promise<CheckInScore>;
  /** Uma página de quem chegou ou de quem falta, depois de `after`. */
  list(input: {
    weddingId: string;
    kind: CheckInListKind;
    after: CheckInListKey | null;
    limit: number;
  }): Promise<CheckInListRow[]>;
  /** Pela função do banco: ninguém lê o link do grupo em coluna (RN06). */
  partyByToken(input: { weddingId: string; token: string }): Promise<string | null>;
  /** O grupo com as pessoas fora da lixeira; nulo se ele não existe ou está nela. */
  party(input: { weddingId: string; partyId: string }): Promise<CheckInPartyRow | null>;
  search(input: { weddingId: string; pattern: string; limit: number }): Promise<CheckInSearchRow[]>;
  /** Quem marcou, por pessoa; a conta excluída vem sem nome e marcada (Conta RN11). */
  checkedInNames(input: { weddingId: string }): Promise<Map<string, CheckedInBy>>;
  /** As pessoas pedidas, fora da lixeira, travadas até o fim da transação. */
  lockGuests(input: {
    weddingId: string;
    guestIds: readonly string[];
  }): Promise<CheckInArrivalRow[]>;
  markArrived(input: {
    weddingId: string;
    guestIds: readonly string[];
    userId: string;
    now: Date;
  }): Promise<void>;
  clearArrival(input: { weddingId: string; guestId: string; now: Date }): Promise<void>;
}

export const CHECK_IN_STORE = Symbol('CheckInStore');
