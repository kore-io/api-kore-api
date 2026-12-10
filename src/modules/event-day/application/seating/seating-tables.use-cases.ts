import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  SEATING_STORE,
  type SeatingStore,
  type SeatingTableRow,
} from '@/modules/event-day/application/ports/seating-store.port';
import {
  SeatingTableLimitReachedError,
  SeatingTableNameTakenError,
  SeatingTableNotFoundError,
  SeatingTableVersionConflictError,
} from '@/modules/event-day/domain/event-day.errors';
import { SEATING_TABLES_MAX } from '@/modules/event-day/domain/seating';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';

interface Actor {
  userId: string;
  weddingId: string;
  ip: string | null;
  now: Date;
}

export type SeatingTableView = SeatingTableRow & { occupied: number };

/** O log das mesas leva só ids (RN10): o nome da mesa pode ser o de uma pessoa. */
const entry = ({ userId, weddingId, ip }: Actor, action: string, tableId: string) => ({
  action,
  actorKind: 'user' as const,
  actorUserId: userId,
  weddingId,
  entityType: 'seating_table',
  entityId: tableId,
  ...(ip ? { ip } : {}),
});

/** Nova mesa (RN03): até 100, com o nome livre no casamento. */
@Injectable()
export class CreateSeatingTable {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SEATING_STORE) private readonly store: SeatingStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({
    name,
    seats,
    ...actor
  }: Actor & { name: string; seats: number }): Promise<SeatingTableView> {
    const { userId, weddingId, now } = actor;
    await this.authorization.requireEventDay({ userId, weddingId, action: 'manage_seating' });
    await this.store.lockWedding({ weddingId });
    if ((await this.store.tables({ weddingId })).length >= SEATING_TABLES_MAX)
      throw new SeatingTableLimitReachedError();
    if (await this.store.nameTaken({ weddingId, name })) throw new SeatingTableNameTakenError();
    const id = uuidV7({ now: now.getTime() });
    await this.store.createTable({ weddingId, id, name, seats, now });
    await this.log.record({ entry: entry(actor, 'seating_table.created', id) });
    return { id, name, seats, version: 1, occupied: 0 };
  }
}

/** Editar a mesa (RN03): com a versão; passar dos lugares só avisa (RN06). */
@Injectable()
export class UpdateSeatingTable {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SEATING_STORE) private readonly store: SeatingStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({
    tableId,
    changes,
    version,
    ...actor
  }: Actor & {
    tableId: string;
    changes: { name?: string; seats?: number };
    version: number;
  }): Promise<SeatingTableView> {
    const { userId, weddingId, now } = actor;
    await this.authorization.requireEventDay({ userId, weddingId, action: 'manage_seating' });
    await this.store.lockWedding({ weddingId });
    const table = await this.store.findTable({ weddingId, tableId });
    if (!table) throw new SeatingTableNotFoundError();
    if (table.version !== version) throw new SeatingTableVersionConflictError();
    const name = changes.name ?? table.name;
    const seats = changes.seats ?? table.seats;
    if (await this.store.nameTaken({ weddingId, name, exceptId: tableId }))
      throw new SeatingTableNameTakenError();
    await this.store.updateTable({ weddingId, tableId, name, seats, version: version + 1, now });
    await this.log.record({ entry: entry(actor, 'seating_table.updated', tableId) });
    const occupied = (await this.store.occupancy({ weddingId })).get(tableId) ?? 0;
    return { id: tableId, name, seats, version: version + 1, occupied };
  }
}

/** Remover a mesa (RN08): quem estava nela volta para "sem mesa". */
@Injectable()
export class RemoveSeatingTable {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SEATING_STORE) private readonly store: SeatingStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({ tableId, ...actor }: Actor & { tableId: string }): Promise<void> {
    const { userId, weddingId, now } = actor;
    await this.authorization.requireEventDay({ userId, weddingId, action: 'manage_seating' });
    await this.store.lockWedding({ weddingId });
    await this.store.lockSeating({ weddingId, exclusive: true });
    if (!(await this.store.findTable({ weddingId, tableId })))
      throw new SeatingTableNotFoundError();
    const unseated = await this.store.removeTable({ weddingId, tableId, now });
    const logged = entry(actor, 'seating_table.removed', tableId);
    await this.log.record({ entry: { ...logged, data: { unseated } } });
  }
}
