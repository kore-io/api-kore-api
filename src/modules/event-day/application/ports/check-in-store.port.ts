import type { CheckInWedding } from '@/modules/event-day/domain/check-in';

type RsvpStatus = 'pending' | 'confirmed' | 'declined';

/** Só o que a equipe pode ver (Equipe do evento RN06): nenhum contato. */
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

/** O Check-in, na transação da requisição: de quem tem vínculo, da equipe ou do suporte. */
export interface CheckInStore {
  wedding(input: { weddingId: string }): Promise<CheckInWedding>;
  /** Pela função do banco: ninguém lê o link do grupo em coluna (RN06). */
  partyByToken(input: { weddingId: string; token: string }): Promise<string | null>;
  /** O grupo com as pessoas fora da lixeira; nulo se ele não existe ou está nela. */
  party(input: { weddingId: string; partyId: string }): Promise<CheckInPartyRow | null>;
  search(input: { weddingId: string; pattern: string; limit: number }): Promise<CheckInSearchRow[]>;
  /** O nome de quem marcou, por pessoa; sem a conta, não há nome (RN17). */
  checkedInNames(input: { weddingId: string }): Promise<Map<string, string | null>>;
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
