import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  EventDaySettings,
  SeatedGuestRow,
  SeatingGuestRow,
  SeatingStore,
  SeatingTableRow,
} from '@/modules/event-day/application/ports/seating-store.port';

const TABLE = {
  id: true,
  name: true,
  seats: true,
  version: true,
} satisfies Prisma.SeatingTableSelect;

@Injectable()
export class PrismaSeatingStore implements SeatingStore {
  constructor(private readonly tenant: TenantTransaction) {}

  tables({ weddingId }: { weddingId: string }): Promise<SeatingTableRow[]> {
    return this.tenant
      .client()
      .seatingTable.findMany({ where: { weddingId, deletedAt: null }, select: TABLE });
  }

  async occupancy({ weddingId }: { weddingId: string }): Promise<Map<string, number>> {
    const rows = await this.tenant.client().$queryRaw<{ id: string; occupied: number }[]>`
      SELECT table_id::text AS id, occupied FROM seating_occupancy(${weddingId}::uuid)`;
    return new Map(rows.map((row) => [row.id, row.occupied]));
  }

  findTable({ weddingId, tableId }: { weddingId: string; tableId: string }) {
    return this.tenant.client().seatingTable.findFirst({
      where: { weddingId, id: tableId, deletedAt: null },
      select: TABLE,
    });
  }

  async nameTaken({
    weddingId,
    name,
    exceptId,
  }: {
    weddingId: string;
    name: string;
    exceptId?: string;
  }): Promise<boolean> {
    // A mesma expressão do índice único (sem maiúscula nem acento).
    const rows = await this.tenant.client().$queryRaw<unknown[]>`
      SELECT 1 FROM seating_tables
      WHERE wedding_id = ${weddingId}::uuid AND deleted_at IS NULL
        AND lower(f_unaccent(name)) = lower(f_unaccent(${name}))
        ${exceptId ? Prisma.sql`AND id <> ${exceptId}::uuid` : Prisma.empty}
      LIMIT 1`;
    return rows.length > 0;
  }

  async lockWedding({ weddingId }: { weddingId: string }): Promise<void> {
    // NO KEY UPDATE: não segura quem só referencia o casamento (o RSVP).
    await this.tenant.client().$queryRaw`
      SELECT id FROM weddings WHERE id = ${weddingId}::uuid FOR NO KEY UPDATE`;
  }

  async lockSeating({
    weddingId,
    exclusive,
  }: {
    weddingId: string;
    exclusive: boolean;
  }): Promise<void> {
    const key = Prisma.sql`hashtextextended(${`seating:${weddingId}`}, 0)`;
    await this.tenant
      .client()
      .$executeRaw(
        exclusive
          ? Prisma.sql`SELECT pg_advisory_xact_lock(${key})`
          : Prisma.sql`SELECT pg_advisory_xact_lock_shared(${key})`,
      );
  }

  async createTable({
    weddingId,
    id,
    name,
    seats,
    now,
  }: Parameters<SeatingStore['createTable']>[0]): Promise<void> {
    await this.tenant.client().seatingTable.createMany({
      data: [{ id, weddingId, name, seats, createdAt: now, updatedAt: now }],
    });
  }

  async updateTable({
    weddingId,
    tableId,
    name,
    seats,
    version,
    now,
  }: Parameters<SeatingStore['updateTable']>[0]): Promise<void> {
    await this.tenant.client().seatingTable.updateMany({
      where: { weddingId, id: tableId },
      data: { name, seats, version, updatedAt: now },
    });
  }

  async removeTable({
    weddingId,
    tableId,
    now,
  }: Parameters<SeatingStore['removeTable']>[0]): Promise<number> {
    const tx = this.tenant.client();
    await tx.seatingTable.updateMany({
      where: { weddingId, id: tableId },
      data: { deletedAt: now, updatedAt: now },
    });
    const { count } = await tx.guest.updateMany({
      where: { weddingId, seatingTableId: tableId },
      data: { seatingTableId: null, updatedAt: now },
    });
    return count;
  }

  async guests({ weddingId }: { weddingId: string }): Promise<SeatingGuestRow[]> {
    const rows = await this.tenant.client().guest.findMany({
      where: { weddingId, OR: [{ deletedAt: null }, { seatingTableId: { not: null } }] },
      orderBy: [{ joinedPartyAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        partyId: true,
        name: true,
        isPlusOne: true,
        ageGroup: true,
        rsvpStatus: true,
        deletedAt: true,
        seatingTableId: true,
        restoredAt: true,
        seatedAt: true,
        seatNoticeAckAt: true,
        party: { select: { name: true } },
      },
    });
    return rows.map(({ party, seatingTableId, ...row }) => ({
      ...row,
      partyName: party.name,
      tableId: seatingTableId,
    }));
  }

  async lockGuests({
    weddingId,
    guestIds,
  }: {
    weddingId: string;
    guestIds: readonly string[];
  }): Promise<SeatedGuestRow[]> {
    // Na ordem do id, para dois lotes não se travarem.
    return this.tenant.client().$queryRaw<SeatedGuestRow[]>`
      SELECT id::text AS id, party_id::text AS "partyId", rsvp_status::text AS "rsvpStatus",
             deleted_at AS "deletedAt", seating_table_id::text AS "tableId"
      FROM guests
      WHERE wedding_id = ${weddingId}::uuid AND id = ANY (${[...guestIds]}::uuid[])
      ORDER BY id
      FOR NO KEY UPDATE`;
  }

  async seat({ weddingId, guestIds, tableId, now }: Parameters<SeatingStore['seat']>[0]) {
    await this.tenant.client().guest.updateMany({
      where: { weddingId, id: { in: [...guestIds] } },
      data: {
        seatingTableId: tableId,
        updatedAt: now,
        ...(tableId === null ? {} : { seatedAt: now }),
      },
    });
  }

  async acknowledge({ weddingId, guestId, now }: Parameters<SeatingStore['acknowledge']>[0]) {
    await this.tenant.client().guest.updateMany({
      where: { weddingId, id: guestId },
      data: { seatNoticeAckAt: now, updatedAt: now },
    });
  }

  async settings({ weddingId }: { weddingId: string }): Promise<EventDaySettings> {
    return this.tenant.client().wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: { showTableOnSite: true, showQrOnSite: true },
    });
  }

  async updateSettings({ weddingId, changes, now }: Parameters<SeatingStore['updateSettings']>[0]) {
    await this.tenant.client().wedding.updateMany({
      where: { id: weddingId },
      data: { ...changes, updatedAt: now },
    });
  }
}
