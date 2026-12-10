import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  SEATING_STORE,
  type SeatedGuestRow,
  type SeatingStore,
} from '@/modules/event-day/application/ports/seating-store.port';
import {
  SeatingGuestDeclinedError,
  SeatingGuestNotFoundError,
  SeatingTableNotFoundError,
} from '@/modules/event-day/domain/event-day.errors';
import { seatingRefusal, type SeatingSkipReason } from '@/modules/event-day/domain/seating';

interface Actor {
  userId: string;
  weddingId: string;
  ip: string | null;
  now: Date;
}

/** Sentar e tirar, para o PUT de uma pessoa e para o lote (RN04, RN05 e RN10). */
@Injectable()
export class SeatingWrites {
  constructor(
    @Inject(SEATING_STORE) private readonly store: SeatingStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  /** Trava as pessoas pedidas; com mesa, ela tem de existir. */
  async prepare({
    weddingId,
    guestIds,
    tableId,
  }: {
    weddingId: string;
    guestIds: readonly string[];
    tableId: string | null;
  }): Promise<Map<string, SeatedGuestRow>> {
    await this.store.lockSeating({ weddingId, exclusive: false });
    if (tableId !== null && !(await this.store.findTable({ weddingId, tableId })))
      throw new SeatingTableNotFoundError();
    const guests = await this.store.lockGuests({ weddingId, guestIds });
    return new Map(guests.map((guest) => [guest.id, guest]));
  }

  /** Grava e põe no log uma linha por pessoa que de fato mudou, só com ids. */
  async apply({
    userId,
    weddingId,
    ip,
    now,
    guests,
    tableId,
    asEventStaff = false,
  }: Actor & {
    guests: readonly SeatedGuestRow[];
    tableId: string | null;
    asEventStaff?: boolean;
  }): Promise<void> {
    if (guests.length === 0) return;
    await this.store.seat({ weddingId, guestIds: guests.map(({ id }) => id), tableId, now });
    for (const guest of guests) {
      if (guest.tableId === tableId) continue;
      await this.log.record({
        entry: {
          action: tableId === null ? 'guest.unseated' : 'guest.seated',
          actorKind: 'user',
          actorUserId: userId,
          weddingId,
          entityType: 'guest',
          entityId: guest.id,
          data: {
            partyId: guest.partyId,
            fromTableId: guest.tableId,
            toTableId: tableId,
            // O papel vai na linha: o acesso some no expurgo (decisão 410(4)).
            ...(asEventStaff ? { actorRole: 'event_staff' } : {}),
          },
          ...(ip ? { ip } : {}),
        },
      });
    }
  }
}

/**
 * Sentar ou tirar uma pessoa (RN04 e RN05). Tirar vale sempre, também para quem
 * recusou e para quem está na lixeira; a última gravação vale.
 */
@Injectable()
export class SeatGuest {
  constructor(
    private readonly authorization: WeddingAuthorization,
    private readonly seating: SeatingWrites,
  ) {}

  async execute({
    guestId,
    tableId,
    ...actor
  }: Actor & { guestId: string; tableId: string | null }): Promise<void> {
    const { userId, weddingId } = actor;
    const role = await this.authorization.requireEventDay({
      userId,
      weddingId,
      action: 'move_seat',
    });
    const found = await this.seating.prepare({ weddingId, guestIds: [guestId], tableId });
    const guest = found.get(guestId);
    if (!guest) throw new SeatingGuestNotFoundError();
    if (tableId !== null) {
      const refusal = seatingRefusal(guest);
      if (refusal === 'declined') throw new SeatingGuestDeclinedError();
      if (refusal) throw new SeatingGuestNotFoundError();
    }
    const asEventStaff = role === 'event_staff';
    await this.seating.apply({ ...actor, guests: [guest], tableId, asEventStaff });
  }
}

export interface SeatAssignments {
  seated: string[];
  skipped: { guestId: string; reason: SeatingSkipReason }[];
}

/** "Sentar na mesa…" em lote (RN04 e RN05): quem não pode fica de fora, com o motivo. */
@Injectable()
export class AssignSeats {
  constructor(
    private readonly authorization: WeddingAuthorization,
    private readonly seating: SeatingWrites,
  ) {}

  async execute({
    guestIds,
    tableId,
    ...actor
  }: Actor & { guestIds: readonly string[]; tableId: string | null }): Promise<SeatAssignments> {
    const { userId, weddingId } = actor;
    await this.authorization.requireEventDay({ userId, weddingId, action: 'manage_seating' });
    const found = await this.seating.prepare({ weddingId, guestIds, tableId });
    const guests: SeatedGuestRow[] = [];
    const skipped: SeatAssignments['skipped'] = [];
    for (const guestId of guestIds) {
      const guest = found.get(guestId);
      // Tirar da mesa vale para quem existe, recusado ou na lixeira (RN04).
      const reason = tableId === null && guest ? null : seatingRefusal(guest);
      if (reason) skipped.push({ guestId, reason });
      else if (guest) guests.push(guest);
    }
    await this.seating.apply({ ...actor, guests, tableId });
    return { seated: guests.map(({ id }) => id), skipped };
  }
}

/** O "Ok" de quem voltou da lixeira (RN07). */
@Injectable()
export class AcknowledgeSeatNotice {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SEATING_STORE) private readonly store: SeatingStore,
  ) {}

  async execute({
    userId,
    weddingId,
    guestId,
    now,
  }: {
    userId: string;
    weddingId: string;
    guestId: string;
    now: Date;
  }): Promise<void> {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'manage_seating' });
    const [guest] = await this.store.lockGuests({ weddingId, guestIds: [guestId] });
    if (!guest || guest.deletedAt) throw new SeatingGuestNotFoundError();
    await this.store.acknowledge({ weddingId, guestId, now });
  }
}
