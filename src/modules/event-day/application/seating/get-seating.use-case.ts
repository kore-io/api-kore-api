import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  SEATING_STORE,
  type EventDaySettings,
  type SeatingGuestRow,
  type SeatingStore,
  type SeatingTableRow,
} from '@/modules/event-day/application/ports/seating-store.port';
import {
  attentionReason,
  canBeSeated,
  compareNames,
  seatingTotals,
  type SeatingAttentionReason,
} from '@/modules/event-day/domain/seating';

export interface SeatingMap {
  tables: (SeatingTableRow & { occupied: number })[];
  guests: SeatingGuestRow[];
  attention: (SeatingGuestRow & { reason: SeatingAttentionReason })[];
  totals: { seated: number; unseated: number; freeSeats: number };
  settings: EventDaySettings;
}

/** O grupo junto, na ordem dele (a leitura já vem na ordem de entrada no grupo). */
const byParty = (a: SeatingGuestRow, b: SeatingGuestRow) =>
  compareNames(a.partyName, b.partyName) || a.partyId.localeCompare(b.partyId);

/** O Mapa de mesas numa resposta só (RN03 a RN07 e RN09). */
@Injectable()
export class GetSeating {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SEATING_STORE) private readonly store: SeatingStore,
  ) {}

  async execute({ userId, weddingId }: { userId: string; weddingId: string }): Promise<SeatingMap> {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'view_seating' });
    const occupancy = await this.store.occupancy({ weddingId });
    const tables = (await this.store.tables({ weddingId }))
      .map((table) => ({ ...table, occupied: occupancy.get(table.id) ?? 0 }))
      .sort((a, b) => compareNames(a.name, b.name));
    const all = (await this.store.guests({ weddingId })).sort(byParty);
    const guests = all.filter(canBeSeated);
    return {
      tables,
      guests,
      attention: all.flatMap((guest) => {
        const reason = attentionReason(guest);
        return reason ? [{ ...guest, reason }] : [];
      }),
      totals: seatingTotals({ guests, tables }),
      settings: await this.store.settings({ weddingId }),
    };
  }
}
