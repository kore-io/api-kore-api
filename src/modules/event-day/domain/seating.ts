/** Mapa de mesas (RN03, RN04, RN06 e RN07). */
export const SEATING_TABLES_MAX = 100;
export const SEATING_TABLE_NAME_MAX = 40;
export const SEATING_TABLE_SEATS_MIN = 1;
export const SEATING_TABLE_SEATS_MAX = 50;
/** Pessoas num "Sentar na mesa…" (RN05). */
export const SEATING_BATCH_MAX = 200;

export const SEATING_ATTENTION_REASONS = ['declined', 'trashed', 'restored'] as const;
export type SeatingAttentionReason = (typeof SEATING_ATTENTION_REASONS)[number];

export const SEATING_SKIP_REASONS = ['declined', 'trashed', 'not_found'] as const;
export type SeatingSkipReason = (typeof SEATING_SKIP_REASONS)[number];

export interface SeatingGuestState {
  rsvpStatus: 'pending' | 'confirmed' | 'declined';
  deletedAt: Date | null;
  tableId: string | null;
  restoredAt: Date | null;
  seatedAt: Date | null;
  seatNoticeAckAt: Date | null;
}

const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

/** A ordem natural do nome (RN03): "Mesa 2" antes de "Mesa 10". */
export function compareNames(a: string, b: string): number {
  return collator.compare(a, b);
}

/** Quem pode ser sentado (RN04): confirmado ou pendente, fora da lixeira. */
export function canBeSeated(guest: Pick<SeatingGuestState, 'rsvpStatus' | 'deletedAt'>): boolean {
  return guest.deletedAt === null && guest.rsvpStatus !== 'declined';
}

/**
 * "Precisa de atenção" (RN07), calculado na leitura: só quem está numa mesa. O
 * restaurado sai da lista quando é sentado de novo ou quando alguém dá "Ok"
 * depois da restauração (decisão 407(4)).
 */
export function attentionReason(guest: SeatingGuestState): SeatingAttentionReason | null {
  if (guest.tableId === null) return null;
  if (guest.deletedAt !== null) return 'trashed';
  if (guest.rsvpStatus === 'declined') return 'declined';
  const { restoredAt } = guest;
  if (restoredAt === null) return null;
  const seen = [guest.seatedAt, guest.seatNoticeAckAt].some(
    (at) => at !== null && at >= restoredAt,
  );
  return seen ? null : 'restored';
}

/** Por que a pessoa não senta (RN04); nulo quando senta. */
export function seatingRefusal(
  guest: Pick<SeatingGuestState, 'rsvpStatus' | 'deletedAt'> | undefined,
): SeatingSkipReason | null {
  if (!guest) return 'not_found';
  if (guest.deletedAt !== null) return 'trashed';
  return guest.rsvpStatus === 'declined' ? 'declined' : null;
}

/** Os totais do topo: pessoas sentadas, sem mesa e os lugares que sobram. */
export function seatingTotals({
  guests,
  tables,
}: {
  guests: readonly { tableId: string | null }[];
  tables: readonly { seats: number; occupied: number }[];
}): { seated: number; unseated: number; freeSeats: number } {
  const seated = guests.filter((guest) => guest.tableId !== null).length;
  return {
    seated,
    unseated: guests.length - seated,
    // A mesa acima dos lugares não tira lugar das outras (RN06).
    freeSeats: tables.reduce((sum, table) => sum + Math.max(0, table.seats - table.occupied), 0),
  };
}
