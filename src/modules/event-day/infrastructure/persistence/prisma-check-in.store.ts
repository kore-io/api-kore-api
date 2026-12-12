import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import type {
  CheckedInBy,
  CheckInArrivalRow,
  CheckInListRow,
  CheckInPartyRow,
  CheckInScore,
  CheckInSearchRow,
  CheckInStore,
} from '@/modules/event-day/application/ports/check-in-store.port';
import type {
  CheckInListKey,
  CheckInListKind,
  CheckInWedding,
} from '@/modules/event-day/domain/check-in';
import { TenantTransaction } from '@/shared/database/tenant-transaction';

/** A pessoa como a busca e as listas a mostram, fora da lixeira. */
const PERSON = Prisma.sql`
  g.id::text AS "guestId", g.party_id::text AS "partyId", g.name, p.name AS "partyName",
  g.rsvp_status::text AS "rsvpStatus", t.name AS "tableName", g.checked_in_at AS "checkedInAt"`;
const PEOPLE = Prisma.sql`
  FROM guests g
  JOIN parties p ON p.wedding_id = g.wedding_id AND p.id = g.party_id
  LEFT JOIN seating_tables t
    ON t.wedding_id = g.wedding_id AND t.id = g.seating_table_id AND t.deleted_at IS NULL`;
/** O confirmado do placar: a vaga sem nome nunca é (decisão 407(4)). */
const CONFIRMED = Prisma.sql`(g.rsvp_status = 'confirmed' AND g.name IS NOT NULL)`;

/**
 * Roda no papel da requisição, inclusive o kore_event_staff, que lê por coluna:
 * toda consulta escolhe as colunas e nenhuma toca em contato nem no link.
 */
@Injectable()
export class PrismaCheckInStore implements CheckInStore {
  constructor(private readonly tenant: TenantTransaction) {}

  async wedding({
    weddingId,
  }: {
    weddingId: string;
  }): Promise<CheckInWedding & { slug: string | null }> {
    // A equipe não lê o casamento por tabela; e só chega aqui sem bloqueio nem
    // exclusão agendada (Equipe do evento RN08).
    if (this.tenant.isEventStaffOf(weddingId)) {
      const [row] = await this.tenant.client().$queryRaw<
        [
          {
            context: {
              status: string;
              eventDate: string;
              timezone: string | null;
              slug: string | null;
            };
          },
        ]
      >`SELECT event_staff_context() AS context`;
      const { status, eventDate, timezone, slug } = row.context;
      return {
        slug,
        status,
        eventDate: new Date(`${eventDate}T00:00:00Z`),
        timezone,
        blocked: false,
        deletionScheduled: false,
      };
    }
    const { blockedAt, deletionScheduledFor, ...wedding } = await this.tenant
      .client()
      .wedding.findUniqueOrThrow({
        where: { id: weddingId },
        select: {
          slug: true,
          status: true,
          eventDate: true,
          timezone: true,
          blockedAt: true,
          deletionScheduledFor: true,
        },
      });
    return {
      ...wedding,
      blocked: blockedAt !== null,
      deletionScheduled: deletionScheduledFor !== null,
    };
  }

  async partyByToken({
    weddingId,
    token,
  }: {
    weddingId: string;
    token: string;
  }): Promise<string | null> {
    const [row] = await this.tenant.client().$queryRaw<[{ id: string | null }]>`
      SELECT event_staff_party_by_token(${weddingId}::uuid, ${token})::text AS id`;
    return row.id;
  }

  async party({
    weddingId,
    partyId,
  }: {
    weddingId: string;
    partyId: string;
  }): Promise<CheckInPartyRow | null> {
    const tx = this.tenant.client();
    const party = await tx.party.findFirst({
      where: { weddingId, id: partyId, deletedAt: null },
      select: { name: true },
    });
    if (!party) return null;
    const guests = await tx.guest.findMany({
      where: { weddingId, partyId, deletedAt: null },
      orderBy: [{ joinedPartyAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        isPlusOne: true,
        rsvpStatus: true,
        seatingTableId: true,
        checkedInAt: true,
        checkedInByUserId: true,
      },
    });
    const tables = await tx.seatingTable.findMany({
      where: { weddingId, deletedAt: null },
      select: { id: true, name: true },
    });
    return {
      partyId,
      partyName: party.name,
      guests: guests.map(({ seatingTableId, ...guest }) => ({
        ...guest,
        table: tables.find(({ id }) => id === seatingTableId) ?? null,
      })),
    };
  }

  search({
    weddingId,
    pattern,
    limit,
  }: {
    weddingId: string;
    pattern: string;
    limit: number;
  }): Promise<CheckInSearchRow[]> {
    return this.tenant.client().$queryRaw<CheckInSearchRow[]>`
      SELECT ${PERSON} ${PEOPLE}
      WHERE g.wedding_id = ${weddingId}::uuid AND g.deleted_at IS NULL AND p.deleted_at IS NULL
        AND (lower(f_unaccent(g.name)) LIKE lower(f_unaccent(${pattern}))
             OR lower(f_unaccent(p.name)) LIKE lower(f_unaccent(${pattern})))
      ORDER BY
        -- Quem bate pelo próprio nome vem antes de quem só bate pelo grupo.
        coalesce(lower(f_unaccent(g.name)) LIKE lower(f_unaccent(${pattern})), false) DESC,
        lower(f_unaccent(p.name)), p.id, g.joined_party_at, g.id
      LIMIT ${limit}`;
  }

  async score({ weddingId }: { weddingId: string }): Promise<CheckInScore> {
    // Cada gravação comitada aumenta uma das somas, em qualquer ordem (417(3)).
    const [row] = await this.tenant.client().$queryRaw<[CheckInScore]>`
      SELECT
        count(*) FILTER (WHERE ${CONFIRMED} AND g.checked_in_at IS NOT NULL)::int
          AS "confirmedArrived",
        count(*) FILTER (WHERE ${CONFIRMED})::int AS "confirmedTotal",
        count(*) FILTER (WHERE NOT ${CONFIRMED} AND g.checked_in_at IS NOT NULL)::int
          AS "unconfirmedArrived",
        concat_ws('.',
          count(*),
          coalesce(sum(g.event_day_rev), 0),
          (SELECT coalesce(sum(version), 0) FROM parties
           WHERE wedding_id = ${weddingId}::uuid AND deleted_at IS NULL),
          (SELECT coalesce(sum(version), 0) FROM seating_tables
           WHERE wedding_id = ${weddingId}::uuid AND deleted_at IS NULL)
        ) AS revision
      FROM guests g
      JOIN parties p ON p.wedding_id = g.wedding_id AND p.id = g.party_id
      WHERE g.wedding_id = ${weddingId}::uuid AND g.deleted_at IS NULL AND p.deleted_at IS NULL`;
    return row;
  }

  async list({
    weddingId,
    kind,
    after,
    limit,
  }: {
    weddingId: string;
    kind: CheckInListKind;
    after: CheckInListKey | null;
    limit: number;
  }): Promise<CheckInListRow[]> {
    const arrived = kind === 'arrived';
    const filter = arrived
      ? Prisma.sql`g.checked_in_at IS NOT NULL`
      : Prisma.sql`g.checked_in_at IS NULL AND ${CONFIRMED}`;
    const order = arrived
      ? Prisma.sql`g.checked_in_at DESC, g.id DESC`
      : Prisma.sql`lower(f_unaccent(p.name)), p.id, g.joined_party_at, g.id`;
    const next =
      after === null
        ? Prisma.empty
        : after.kind === 'arrived'
          ? Prisma.sql`AND (g.checked_in_at, g.id) <
              (${after.checkedInAt}::timestamptz, ${after.guestId}::uuid)`
          : Prisma.sql`AND (lower(f_unaccent(p.name)), p.id, g.joined_party_at, g.id) >
              (${after.partyKey}, ${after.partyId}::uuid, ${after.joinedAt}::timestamptz,
               ${after.guestId}::uuid)`;
    const rows = await this.tenant.client().$queryRaw<
      (CheckInSearchRow & { partyKey: string; joinedAt: Date })[]
    >`
      SELECT ${PERSON}, lower(f_unaccent(p.name)) AS "partyKey", g.joined_party_at AS "joinedAt"
      ${PEOPLE}
      WHERE g.wedding_id = ${weddingId}::uuid AND g.deleted_at IS NULL AND p.deleted_at IS NULL
        AND ${filter} ${next}
      ORDER BY ${order}
      LIMIT ${limit}`;
    return rows.map(({ partyKey, joinedAt, ...person }) => ({
      person,
      key:
        arrived && person.checkedInAt
          ? { kind: 'arrived', checkedInAt: person.checkedInAt, guestId: person.guestId }
          : {
              kind: 'missing',
              partyKey,
              partyId: person.partyId,
              joinedAt,
              guestId: person.guestId,
            },
    }));
  }

  async checkedInNames({ weddingId }: { weddingId: string }): Promise<Map<string, CheckedInBy>> {
    const rows = await this.tenant.client().$queryRaw<
      { id: string; name: string | null; deleted: boolean }[]
    >`SELECT user_id::text AS id, name, account_deleted AS deleted
      FROM event_day_checked_in_names(${weddingId}::uuid)`;
    return new Map(
      rows.map(({ id, name, deleted }) => [
        id,
        { name: deleted ? null : name, accountDeleted: deleted },
      ]),
    );
  }

  lockGuests({
    weddingId,
    guestIds,
  }: {
    weddingId: string;
    guestIds: readonly string[];
  }): Promise<CheckInArrivalRow[]> {
    // Na ordem do id, para dois lotes não se travarem.
    return this.tenant.client().$queryRaw<CheckInArrivalRow[]>`
      SELECT id::text AS id, party_id::text AS "partyId", checked_in_at AS "checkedInAt",
             checked_in_by_user_id::text AS "checkedInByUserId"
      FROM guests
      WHERE wedding_id = ${weddingId}::uuid AND id = ANY (${[...guestIds]}::uuid[])
        AND deleted_at IS NULL
      ORDER BY id
      FOR NO KEY UPDATE`;
  }

  async markArrived({
    weddingId,
    guestIds,
    userId,
    now,
  }: Parameters<CheckInStore['markArrived']>[0]): Promise<void> {
    // Não toca na versão do grupo (RN09).
    await this.tenant.client().guest.updateMany({
      where: { weddingId, id: { in: [...guestIds] }, checkedInAt: null },
      data: { checkedInAt: now, checkedInByUserId: userId, updatedAt: now },
    });
  }

  async clearArrival({ weddingId, guestId, now }: Parameters<CheckInStore['clearArrival']>[0]) {
    await this.tenant.client().guest.updateMany({
      where: { weddingId, id: guestId },
      data: { checkedInAt: null, checkedInByUserId: null, updatedAt: now },
    });
  }
}
