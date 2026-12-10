import type { SeatingGuestState } from '@/modules/event-day/domain/seating';

export interface SeatingTableRow {
  id: string;
  name: string;
  seats: number;
  version: number;
}

export interface SeatingGuestRow extends SeatingGuestState {
  id: string;
  partyId: string;
  partyName: string;
  name: string | null;
  isPlusOne: boolean;
  ageGroup: 'adult' | 'child' | 'baby' | null;
}

export interface SeatedGuestRow {
  id: string;
  partyId: string;
  rsvpStatus: SeatingGuestState['rsvpStatus'];
  deletedAt: Date | null;
  tableId: string | null;
}

export interface EventDaySettings {
  showTableOnSite: boolean;
  showQrOnSite: boolean;
}

/** O mapa de mesas, na transação da requisição. */
export interface SeatingStore {
  /** Fora as removidas, sem ordem. */
  tables(input: { weddingId: string }): Promise<SeatingTableRow[]>;
  /** Lugares ocupados por mesa, pela conta do banco (RN06). */
  occupancy(input: { weddingId: string }): Promise<Map<string, number>>;
  findTable(input: { weddingId: string; tableId: string }): Promise<SeatingTableRow | null>;
  nameTaken(input: { weddingId: string; name: string; exceptId?: string }): Promise<boolean>;
  /** Trava o casamento até o fim da transação: o limite e o nome das mesas. */
  lockWedding(input: { weddingId: string }): Promise<void>;
  /**
   * Quem senta trava em modo compartilhado e quem remove uma mesa em modo
   * exclusivo, para ninguém sentar numa mesa que está sendo removida.
   */
  lockSeating(input: { weddingId: string; exclusive: boolean }): Promise<void>;
  createTable(input: {
    weddingId: string;
    id: string;
    name: string;
    seats: number;
    now: Date;
  }): Promise<void>;
  updateTable(input: {
    weddingId: string;
    tableId: string;
    name: string;
    seats: number;
    version: number;
    now: Date;
  }): Promise<void>;
  /** Exclusão lógica; todos os convidados dela ficam sem mesa (RN08). */
  removeTable(input: { weddingId: string; tableId: string; now: Date }): Promise<number>;
  /** Quem não está na lixeira e quem, mesmo nela, ainda tem mesa. */
  guests(input: { weddingId: string }): Promise<SeatingGuestRow[]>;
  /** As pessoas pedidas, travadas até o fim da transação (a última vale, RN05). */
  lockGuests(input: { weddingId: string; guestIds: readonly string[] }): Promise<SeatedGuestRow[]>;
  /** Senta (grava o seatedAt) ou, com a mesa nula, tira. Não sobe a versão do grupo (RN10). */
  seat(input: {
    weddingId: string;
    guestIds: readonly string[];
    tableId: string | null;
    now: Date;
  }): Promise<void>;
  acknowledge(input: { weddingId: string; guestId: string; now: Date }): Promise<void>;
  settings(input: { weddingId: string }): Promise<EventDaySettings>;
  updateSettings(input: {
    weddingId: string;
    changes: Partial<EventDaySettings>;
    now: Date;
  }): Promise<void>;
}

export const SEATING_STORE = Symbol('SeatingStore');
