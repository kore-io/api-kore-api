import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  type CheckedInBy,
  CHECK_IN_STORE,
  type CheckInArrivalRow,
  type CheckInStore,
} from '@/modules/event-day/application/ports/check-in-store.port';
import {
  checkInState,
  type CheckInSkipReason,
  type CheckInSource,
} from '@/modules/event-day/domain/check-in';
import {
  CheckInClosedError,
  SeatingGuestNotFoundError,
} from '@/modules/event-day/domain/event-day.errors';

interface Actor {
  userId: string;
  weddingId: string;
  /** Por onde a pessoa foi achada, quando o app diz (RN15). */
  via: CheckInSource | null;
  ip: string | null;
  now: Date;
}

/** O que marcar e desfazer têm em comum: quem pode, quando e o log (RN01, RN02 e RN15). */
@Injectable()
export class ArrivalWrites {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(CHECK_IN_STORE) private readonly store: CheckInStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  /** Confere o papel e a janela; devolve se quem grava é a equipe. */
  async open({ userId, weddingId, now }: Actor): Promise<{ asEventStaff: boolean }> {
    const role = await this.authorization.requireEventDay({
      userId,
      weddingId,
      action: 'check_in',
    });
    // O Ver como o casal e o bloqueio já pararam nos guards.
    const { mode } = checkInState({
      wedding: await this.store.wedding({ weddingId }),
      support: false,
      now,
    });
    if (mode !== 'live') throw new CheckInClosedError();
    return { asEventStaff: role === 'event_staff' };
  }

  /** Uma linha por pessoa, só com ids. */
  async record(
    { userId, weddingId, via, ip }: Actor,
    {
      action,
      guest,
      asEventStaff,
    }: {
      action: 'guest.checked_in' | 'guest.check_in_undone';
      guest: CheckInArrivalRow;
      asEventStaff: boolean;
    },
  ): Promise<void> {
    await this.log.record({
      entry: {
        action,
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'guest',
        entityId: guest.id,
        data: {
          partyId: guest.partyId,
          ...(via ? { via } : {}),
          // O papel vai na linha: o acesso some no expurgo (decisão 410(4)).
          ...(asEventStaff ? { actorRole: 'event_staff' } : {}),
        },
        ...(ip ? { ip } : {}),
      },
    });
  }
}

export interface Arrival {
  guestId: string;
  checkedInAt: Date;
  checkedInBy: CheckedInBy;
}

/** "Chegou" (RN09): grava se ainda não havia; a primeira hora fica. */
@Injectable()
export class CheckInGuest {
  constructor(
    private readonly writes: ArrivalWrites,
    @Inject(CHECK_IN_STORE) private readonly store: CheckInStore,
  ) {}

  async execute({ guestId, ...actor }: Actor & { guestId: string }): Promise<Arrival> {
    const { userId, weddingId, now } = actor;
    const { asEventStaff } = await this.writes.open(actor);
    const [guest] = await this.store.lockGuests({ weddingId, guestIds: [guestId] });
    if (!guest) throw new SeatingGuestNotFoundError();
    if (!guest.checkedInAt) {
      await this.store.markArrived({ weddingId, guestIds: [guestId], userId, now });
      await this.writes.record(actor, { action: 'guest.checked_in', guest, asEventStaff });
    }
    const by = guest.checkedInAt ? guest.checkedInByUserId : userId;
    // Depois de gravar: o nome sai de quem aparece nas chegadas do casamento.
    const names = await this.store.checkedInNames({ weddingId });
    return {
      guestId,
      checkedInAt: guest.checkedInAt ?? now,
      checkedInBy: (by ? names.get(by) : undefined) ?? { name: null, accountDeleted: false },
    };
  }
}

/** Desfazer (RN09): apaga a chegada; sem chegada, não há o que fazer. */
@Injectable()
export class UndoCheckIn {
  constructor(
    private readonly writes: ArrivalWrites,
    @Inject(CHECK_IN_STORE) private readonly store: CheckInStore,
  ) {}

  async execute({ guestId, ...actor }: Actor & { guestId: string }): Promise<void> {
    const { weddingId, now } = actor;
    const { asEventStaff } = await this.writes.open(actor);
    const [guest] = await this.store.lockGuests({ weddingId, guestIds: [guestId] });
    if (!guest) throw new SeatingGuestNotFoundError();
    if (!guest.checkedInAt) return;
    await this.store.clearArrival({ weddingId, guestId, now });
    await this.writes.record(actor, { action: 'guest.check_in_undone', guest, asEventStaff });
  }
}

export interface BatchArrivals {
  marked: string[];
  skipped: { guestId: string; reason: CheckInSkipReason }[];
}

/** "Marcar todos os confirmados" (RN09): um pedido, a mesma regra por pessoa. */
@Injectable()
export class CheckInGuests {
  constructor(
    private readonly writes: ArrivalWrites,
    @Inject(CHECK_IN_STORE) private readonly store: CheckInStore,
  ) {}

  async execute({
    guestIds,
    ...actor
  }: Actor & { guestIds: readonly string[] }): Promise<BatchArrivals> {
    const { userId, weddingId, now } = actor;
    const { asEventStaff } = await this.writes.open(actor);
    const found = new Map(
      (await this.store.lockGuests({ weddingId, guestIds })).map((guest) => [guest.id, guest]),
    );
    const arriving: CheckInArrivalRow[] = [];
    const skipped: BatchArrivals['skipped'] = [];
    for (const guestId of guestIds) {
      const guest = found.get(guestId);
      if (!guest) skipped.push({ guestId, reason: 'not_found' });
      else if (guest.checkedInAt) skipped.push({ guestId, reason: 'already_checked_in' });
      else arriving.push(guest);
    }
    const marked = arriving.map(({ id }) => id);
    if (marked.length > 0)
      await this.store.markArrived({ weddingId, guestIds: marked, userId, now });
    for (const guest of arriving)
      await this.writes.record(actor, { action: 'guest.checked_in', guest, asEventStaff });
    return { marked, skipped };
  }
}
