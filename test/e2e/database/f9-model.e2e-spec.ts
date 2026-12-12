import { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { purgeWeddingData } from '@/modules/access/infrastructure/backoffice/wedding-purge';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import {
  EventStaffTransactionRevokedError,
  TenantTransaction,
} from '@/shared/database/tenant-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { seedWedding } from '../support/factories/weddings';

const RLS = /row-level security/;
const DENIED = /permission denied/;
const CHECK = /violates check constraint/;
const UNIQUE = /duplicate key value/;
const FOREIGN_KEY = /violates foreign key constraint/;
const GUARD = /guests_event_staff_check_in_guard/;

// Casamento em 14/11/2026, fuso America/Sao_Paulo: a janela vai de 13/11 00:00
// a 15/11 12:00 (Equipe do evento RN05). O relógio é sempre injetado.
const EVENT_DATE = new Date('2026-11-14T00:00:00Z');
const IN_WINDOW = new Date('2026-11-14T18:00:00-03:00');

/**
 * Migration da F9 direto no SQL, com o usuário real da API (kore_api) nos
 * papéis do app, da equipe do evento (kore_event_staff) e do Ver como o casal
 * (kore_support): o isolamento por coluna (Equipe do evento RN08), a janela
 * (RN05), as mesas (Mapa de mesas RN03, RN06, RN14) e o expurgo. Cada caso numa
 * transação desfeita; o cenário é gravado pelo kore_backoffice.
 */
describe('Migration da F9, Dia do evento (banco real, usuário kore_api; ADR-40)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let tenant: TenantTransaction;
  let api: Client;
  let ana: string; // dona
  let juliana: string; // colaboradora
  let carla: string; // equipe do evento
  let bruno: string; // equipe de outro casamento
  let admin: string;
  let s: Awaited<ReturnType<typeof scenario>>;
  let other: Awaited<ReturnType<typeof scenario>>;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    tenant = app.get(TenantTransaction);
    api = new Client({ connectionString: process.env.DATABASE_URL });
    await api.connect();
    const user = async (name: string, platformRole: 'none' | 'admin' = 'none') =>
      (
        await db.user.create({
          data: { email: `${randomUUID()}@kore.local`, name, platformRole },
        })
      ).id;
    ana = await user('Ana Moreira');
    juliana = await user('Juliana Prado');
    carla = await user('Carla Nunes');
    bruno = await user('Bruno Reis');
    admin = await user('Sérgio Matos', 'admin');
    s = await scenario(carla);
    other = await scenario(bruno);
  });

  afterAll(async () => {
    await api?.end();
    await app?.close();
  });

  const access = (
    weddingId: string,
    data: { userId?: string; email?: string; revokedAt?: Date; grantedByUserId?: string } = {},
  ) =>
    db.eventStaffAccess.create({
      data: {
        weddingId,
        email: data.email ?? `${randomUUID()}@kore.local`,
        grantedByUserId: data.grantedByUserId ?? juliana,
        tokenHash: randomUUID(),
        expiresAt: new Date('2026-11-15T15:00:00Z'),
        ...(data.userId
          ? { userId: data.userId, status: 'accepted' as const, acceptedAt: new Date() }
          : {}),
        revokedAt: data.revokedAt,
      },
    });

  /** O casamento de Ana, com Juliana colaboradora e uma pessoa na equipe. */
  async function scenario(staffUserId: string) {
    const { weddingId } = await seedWedding({ db, ownerId: ana, collaboratorIds: [juliana] });
    await db.wedding.update({ where: { id: weddingId }, data: { eventDate: EVENT_DATE } });
    const linkToken = randomBytes(16).toString('base64url');
    const party = (await db.party.create({ data: { weddingId, name: 'Família Rocha', linkToken } }))
      .id;
    const trashedParty = (
      await db.party.create({
        data: {
          weddingId,
          name: 'Família Fora',
          linkToken: randomBytes(16).toString('base64url'),
          deletedAt: new Date(),
        },
      })
    ).id;
    const table = (await db.seatingTable.create({ data: { weddingId, name: 'Mesa 1', seats: 8 } }))
      .id;
    const guest = async (name: string | null, data: Record<string, unknown> = {}) =>
      (
        await db.guest.create({
          data: { weddingId, partyId: party, name, seatingTableId: table, ...data },
        })
      ).id;
    const sandra = await guest('Sandra Rocha', {
      rsvpStatus: 'confirmed',
      ageGroup: 'adult',
      phone: '+5519999990000',
    });
    const noAge = await guest('Pedro Rocha');
    const plusOne = await guest(null, { isPlusOne: true });
    const baby = await guest('Lia Rocha', { ageGroup: 'baby' });
    const declined = await guest('Davi Rocha', { rsvpStatus: 'declined' });
    const trashed = await guest('Rui Rocha', { deletedAt: new Date() });
    const staffAccess = (await access(weddingId, { userId: staffUserId })).id;
    return {
      weddingId,
      party,
      trashedParty,
      linkToken,
      table,
      sandra,
      noAge,
      plusOne,
      baby,
      declined,
      trashed,
      staffAccess,
    };
  }

  async function transaction<T>(
    settings: Record<string, string>,
    role: 'kore_event_staff' | 'kore_support' | null,
    work: () => Promise<T>,
  ): Promise<T> {
    await api.query('BEGIN');
    try {
      for (const [key, value] of Object.entries(settings))
        await api.query('SELECT set_config($1, $2, true)', [key, value]);
      if (role) await api.query(`SET LOCAL ROLE ${role}`);
      return await work();
    } finally {
      await api.query('ROLLBACK');
    }
  }
  const asMember = <T>(userId: string, work: () => Promise<T>) =>
    transaction({ 'app.user_id': userId }, null, work);
  const asStaff = <T>(
    work: () => Promise<T>,
    { userId = carla, weddingId = s.weddingId, now = IN_WINDOW } = {},
  ) =>
    transaction(
      { 'app.user_id': userId, 'app.wedding_id': weddingId, 'app.now': now.toISOString() },
      'kore_event_staff',
      work,
    );

  async function asSupport<T>(weddingId: string, work: () => Promise<T>): Promise<T> {
    const session = await db.supportSession.create({
      data: {
        id: uuidV7(),
        adminUserId: admin,
        weddingId,
        reason: 'Casal não achou o mapa de mesas.',
        startedAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
    return transaction(
      { 'app.wedding_id': weddingId, 'app.support_session_id': session.id },
      'kore_support',
      work,
    );
  }

  async function rejects(sql: string, params: unknown[], pattern: RegExp): Promise<void> {
    await api.query('SAVEPOINT s');
    await expect(api.query(sql, params)).rejects.toThrow(pattern);
    await api.query('ROLLBACK TO SAVEPOINT s');
  }

  const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await api.query(sql, params)).rows as T[];
  const count = async (from: string, params: unknown[] = []) =>
    Number((await rows<{ n: string }>(`SELECT count(*) AS n FROM ${from}`, params))[0].n);

  describe('o que a equipe lê e grava (Equipe do evento RN06 e RN08)', () => {
    it('RN08 - lê as colunas da porta: convidados, grupos e mesas do casamento, sem a lixeira', async () => {
      await asStaff(async () => {
        const guests = await rows<{ id: string }>(
          `SELECT id, name, party_id, rsvp_status, is_plus_one, seating_table_id,
                  checked_in_at, checked_in_by_user_id, joined_party_at, event_day_rev
           FROM guests`,
        );
        expect(guests.map((row) => row.id).sort()).toEqual(
          [s.sandra, s.noAge, s.plusOne, s.baby, s.declined].sort(),
        );
        expect(await rows('SELECT id, name, link_version, version FROM parties')).toHaveLength(1);
        expect(await rows('SELECT id, name, seats FROM seating_tables')).toHaveLength(1);
      });
    });

    it.each([
      'phone',
      'email',
      'dietary_restriction',
      'age_group',
      'song_suggestion',
      'seated_at',
      'restored_at',
    ])('RN06 e RN08 - não lê guests.%s', async (column) => {
      await asStaff(() => rejects(`SELECT ${column} FROM guests`, [], DENIED));
    });

    it.each(['link_token', 'internal_note', 'responded_at'])(
      'RN08 (407(1)) - não lê parties.%s',
      async (column) => {
        await asStaff(() => rejects(`SELECT ${column} FROM parties`, [], DENIED));
      },
    );

    it.each([
      'users',
      'weddings',
      'partners',
      'memberships',
      'tags',
      'guest_tags',
      'event_staff_accesses',
      'application_logs',
      'declared_gifts',
      'payments',
    ])('RN08 (417(2) e (6)) - não lê a tabela %s', async (table) => {
      await asStaff(() => rejects(`SELECT * FROM ${table}`, [], DENIED));
    });

    it.each([
      ['name', `'Outro nome'`],
      ['rsvp_status', `'declined'`],
      ['party_id', 'NULL'],
      ['deleted_at', 'now()'],
    ])('RN06 - não grava guests.%s', async (column, value) => {
      await asStaff(() =>
        rejects(`UPDATE guests SET ${column} = ${value} WHERE id = $1`, [s.sandra], DENIED),
      );
    });

    it('RN06 - não cria mesa, não muda mesa e não cria convidado', async () => {
      await asStaff(async () => {
        await rejects(`UPDATE seating_tables SET seats = 9`, [], DENIED);
        await rejects(`DELETE FROM seating_tables`, [], DENIED);
        await rejects(`INSERT INTO guests (id) VALUES ($1)`, [uuidV7()], DENIED);
        await rejects(`DELETE FROM guests`, [], DENIED);
      });
    });

    it('RN06 - marca a chegada, desfaz e tira da mesa', async () => {
      await asStaff(async () => {
        const mark = await api.query(
          `UPDATE guests SET checked_in_at = now(), checked_in_by_user_id = $2 WHERE id = $1`,
          [s.sandra, carla],
        );
        expect(mark.rowCount).toBe(1);
        const undo = await api.query(
          `UPDATE guests SET checked_in_at = NULL, checked_in_by_user_id = NULL WHERE id = $1`,
          [s.sandra],
        );
        expect(undo.rowCount).toBe(1);
        const move = await api.query(
          `UPDATE guests SET seating_table_id = NULL, seated_at = now(), updated_at = now()
           WHERE id = $1`,
          [s.sandra],
        );
        expect(move.rowCount).toBe(1);
      });
    });

    it('RN08 (417(6)) - não põe a chegada no nome de outra pessoa, nem trocando só a hora', async () => {
      await asStaff(() =>
        rejects(
          `UPDATE guests SET checked_in_at = now(), checked_in_by_user_id = $2 WHERE id = $1`,
          [s.sandra, ana],
          GUARD,
        ),
      );
      await db.guest.update({
        where: { id: s.noAge },
        data: { checkedInAt: IN_WINDOW, checkedInByUserId: ana },
      });
      try {
        await asStaff(async () => {
          await rejects(`UPDATE guests SET checked_in_at = now() WHERE id = $1`, [s.noAge], GUARD);
          // Mudar só a mesa de quem outra pessoa marcou vale.
          const move = await api.query(`UPDATE guests SET seating_table_id = NULL WHERE id = $1`, [
            s.noAge,
          ]);
          expect(move.rowCount).toBe(1);
        });
      } finally {
        await db.guest.update({
          where: { id: s.noAge },
          data: { checkedInAt: null, checkedInByUserId: null },
        });
      }
    });

    it('RN08 (407(3)) - quem está na lixeira não é alcançado pela escrita', async () => {
      await asStaff(async () => {
        const result = await api.query(`UPDATE guests SET seating_table_id = NULL WHERE id = $1`, [
          s.trashed,
        ]);
        expect(result.rowCount).toBe(0);
      });
    });

    it('RN13 - grava no log, sem poder lê-lo', async () => {
      await asStaff(async () => {
        const result = await api.query(
          `INSERT INTO application_logs (id, wedding_id, actor_kind, actor_user_id, action)
           VALUES ($1, $2, 'user', $3, 'guest.checked_in')`,
          [uuidV7(), s.weddingId, carla],
        );
        expect(result.rowCount).toBe(1);
      });
    });

    it('RN07 - outro casamento: nem com o id dele na transação', async () => {
      await asStaff(
        async () => {
          expect(await count('guests')).toBe(0);
          expect(await count('parties')).toBe(0);
          expect(await count('seating_tables')).toBe(0);
        },
        { weddingId: other.weddingId },
      );
    });

    it('RN08 - o kore_app não herda o papel: sem vínculo, a equipe não lê nada fora dele', async () => {
      await transaction(
        {
          'app.user_id': carla,
          'app.wedding_id': s.weddingId,
          'app.now': IN_WINDOW.toISOString(),
        },
        null,
        async () => {
          expect(await count('guests')).toBe(0);
          expect(await count('seating_tables')).toBe(0);
        },
      );
    });
  });

  describe('a janela e a revogação (Equipe do evento RN05, RN09 e RN10)', () => {
    it.each([
      ['12/11 às 23h59', '2026-11-12T23:59:59-03:00', 0],
      ['13/11 às 00h00', '2026-11-13T00:00:00-03:00', 5],
      ['15/11 às 11h59', '2026-11-15T11:59:59-03:00', 5],
      ['15/11 às 12h00', '2026-11-15T12:00:00-03:00', 0],
    ])('RN05 - em %s (%s) a equipe lê %i convidados', async (_label, instant, expected) => {
      await asStaff(async () => expect(await count('guests')).toBe(expected), {
        now: new Date(instant),
      });
    });

    /** Muda o casamento ou o acesso, confere o que a equipe lê e volta. */
    async function withWedding(data: Record<string, unknown>, check: () => Promise<void>) {
      const before = await db.wedding.findUniqueOrThrow({ where: { id: s.weddingId } });
      await db.wedding.update({ where: { id: s.weddingId }, data });
      try {
        await check();
      } finally {
        await db.wedding.update({
          where: { id: s.weddingId },
          data: Object.fromEntries(
            Object.keys(data).map((key) => [key, before[key as keyof typeof before]]),
          ),
        });
      }
    }
    const reads = (expected: number, now = IN_WINDOW) =>
      asStaff(async () => expect(await count('guests')).toBe(expected), { now });

    // O fuso nulo, que a função trata como São Paulo, não existe num casamento
    // não expurgado (chk_weddings_tombstone).
    it('RN05 - a janela é no fuso do casamento', async () => {
      // 13/11 00h30 em São Paulo ainda é 12/11 em Manaus.
      const instant = new Date('2026-11-13T00:30:00-03:00');
      await reads(5, instant);
      await withWedding({ timezone: 'America/Manaus' }, () => reads(0, instant));
    });

    it('RN05 - casamento sem data não tem janela', async () => {
      await withWedding({ eventDate: null }, () => reads(0));
    });

    it('RN10 - casamento bloqueado suspende o acesso, e o desbloqueio devolve', async () => {
      await withWedding({ blockedAt: new Date() }, () => reads(0));
      await reads(5);
    });

    it('RN10 - exclusão agendada suspende o acesso', async () => {
      await withWedding(
        { deletionScheduledFor: new Date('2027-01-10T00:00:00Z'), deletionRequestedByUserId: ana },
        () => reads(0),
      );
    });

    it('RN09 - removido o acesso, a leitura cai na hora', async () => {
      await db.eventStaffAccess.update({
        where: { id: s.staffAccess },
        data: { revokedAt: new Date() },
      });
      try {
        await reads(0);
      } finally {
        await db.eventStaffAccess.update({
          where: { id: s.staffAccess },
          data: { revokedAt: null },
        });
      }
    });

    it('RN04 - o convite pendente não abre nada', async () => {
      const dora = (
        await db.user.create({ data: { email: `${randomUUID()}@kore.local`, name: 'Dora' } })
      ).id;
      await access(s.weddingId);
      await asStaff(async () => expect(await count('guests')).toBe(0), { userId: dora });
    });

    it('RN05 - sem app.now vale o relógio do banco', async () => {
      const today = new Date(new Date().toISOString().slice(0, 10));
      await withWedding({ eventDate: today }, () =>
        transaction(
          { 'app.user_id': carla, 'app.wedding_id': s.weddingId },
          'kore_event_staff',
          async () => expect(await count('guests')).toBe(5),
        ),
      );
    });
  });

  describe('a transação da equipe (runAsEventStaff)', () => {
    it('RN08 - entrega o casamento e grava pelo Prisma sem pedir coluna proibida', async () => {
      const moved = await tenant.runAsEventStaff({
        userId: carla,
        weddingId: s.weddingId,
        now: IN_WINDOW,
        work: async (context) => {
          expect(context).toMatchObject({
            eventDate: '2026-11-14',
            timezone: 'America/Sao_Paulo',
          });
          const result = await tenant.client().guest.updateMany({
            where: { id: s.plusOne, weddingId: s.weddingId },
            data: { checkedInAt: IN_WINDOW, checkedInByUserId: carla },
          });
          await tenant.client().applicationLog.createMany({
            data: [
              {
                weddingId: s.weddingId,
                actorKind: 'user',
                actorUserId: carla,
                action: 'guest.checked_in',
              },
            ],
          });
          return result.count;
        },
      });
      expect(moved).toBe(1);
      await db.guest.update({
        where: { id: s.plusOne },
        data: { checkedInAt: null, checkedInByUserId: null },
      });
    });

    it('RN07 - fora da janela nada roda', async () => {
      const work = jest.fn();
      await expect(
        tenant.runAsEventStaff({
          userId: carla,
          weddingId: s.weddingId,
          now: new Date('2026-11-20T00:00:00Z'),
          work,
        }),
      ).rejects.toThrow(EventStaffTransactionRevokedError);
      expect(work).not.toHaveBeenCalled();
    });
  });

  describe('as funções (417(6) e (7))', () => {
    const byToken = async (weddingId: string, token: string) =>
      (
        await rows<{ id: string | null }>('SELECT event_staff_party_by_token($1, $2) AS id', [
          weddingId,
          token,
        ])
      )[0].id;
    const occupancy = (weddingId: string) =>
      rows<{ table_id: string; occupied: number }>('SELECT * FROM seating_occupancy($1)', [
        weddingId,
      ]);
    const names = async (weddingId: string) =>
      (
        await rows<{ name: string }>('SELECT * FROM event_day_checked_in_names($1)', [weddingId])
      ).map((row) => row.name);

    beforeAll(async () => {
      for (const wedding of [s, other])
        await db.guest.update({
          where: { id: wedding.sandra },
          data: { checkedInAt: IN_WINDOW, checkedInByUserId: juliana },
        });
    });

    it('Mapa de mesas RN06 (407(3)) - contam confirmados, pendentes, sem faixa e a vaga; bebê, recusado e lixeira não', async () => {
      const expected = [{ table_id: s.table, occupied: 3 }];
      await asStaff(async () => expect(await occupancy(s.weddingId)).toEqual(expected));
      await asMember(ana, async () => expect(await occupancy(s.weddingId)).toEqual(expected));
      await asSupport(s.weddingId, async () =>
        expect(await occupancy(s.weddingId)).toEqual(expected),
      );
    });

    it('Check-in RN06 - o token abre o grupo para a equipe, o casal e o suporte; lixeira e token errado, não', async () => {
      await asStaff(async () => {
        expect(await byToken(s.weddingId, s.linkToken)).toBe(s.party);
        expect(await byToken(s.weddingId, 'nao-existe')).toBeNull();
        expect(await byToken(s.weddingId, other.linkToken)).toBeNull();
      });
      await asMember(juliana, async () =>
        expect(await byToken(s.weddingId, s.linkToken)).toBe(s.party),
      );
      await asSupport(s.weddingId, async () =>
        expect(await byToken(s.weddingId, s.linkToken)).toBe(s.party),
      );
    });

    it('417(6) - os nomes de quem marcou saem só com o nome, também no Ver como o casal', async () => {
      await asStaff(async () => expect(await names(s.weddingId)).toEqual(['Juliana Prado']));
      await asSupport(s.weddingId, async () =>
        expect(await names(s.weddingId)).toEqual(['Juliana Prado']),
      );
    });

    it('417(7) - com o id de outro casamento, as funções não devolvem nada à equipe', async () => {
      await asStaff(async () => {
        expect(await byToken(other.weddingId, other.linkToken)).toBeNull();
        expect(await occupancy(other.weddingId)).toEqual([]);
        expect(await names(other.weddingId)).toEqual([]);
      });
    });

    it('417(7) - quem não tem o casamento não lê pelas funções; nem o suporte de outra sessão', async () => {
      const check = async () => {
        expect(await byToken(s.weddingId, s.linkToken)).toBeNull();
        expect(await occupancy(s.weddingId)).toEqual([]);
        expect(await names(s.weddingId)).toEqual([]);
        expect(await rows('SELECT * FROM event_staff_names($1)', [s.weddingId])).toEqual([]);
      };
      await asMember(bruno, check);
      await asSupport(other.weddingId, check);
    });

    it('RN06 - a equipe não lê a lista da equipe nem as sugestões', async () => {
      await asStaff(async () => {
        await rejects('SELECT * FROM event_staff_names($1)', [s.weddingId], DENIED);
        await rejects('SELECT event_staff_suggestions()', [], DENIED);
      });
    });

    it('RN14 - o casal e o suporte leem os nomes da equipe e de quem convidou', async () => {
      const expected = { access_id: s.staffAccess, name: 'Carla Nunes' };
      const list = () => rows('SELECT * FROM event_staff_names($1)', [s.weddingId]);
      await asMember(ana, async () =>
        expect(await list()).toContainEqual({
          ...expected,
          granted_by_name: 'Juliana Prado',
          granted_by_deleted: false,
        }),
      );
      await asSupport(s.weddingId, async () =>
        expect(await list()).toContainEqual({
          ...expected,
          granted_by_name: 'Juliana Prado',
          granted_by_deleted: false,
        }),
      );
    });

    it('RN03 - as sugestões são só os e-mails que a própria pessoa convidou', async () => {
      const email = `${randomUUID()}@kore.local`;
      await access(other.weddingId, { email, grantedByUserId: ana, revokedAt: new Date() });
      const mine = async () =>
        (await rows<{ email: string }>('SELECT event_staff_suggestions() AS email')).map(
          (row) => row.email,
        );
      await asMember(ana, async () => expect(await mine()).toContain(email));
      await asMember(juliana, async () => expect(await mine()).not.toContain(email));
    });
  });

  describe('o casal, a colaboradora e o suporte', () => {
    it('RN01 e RN03 - o casal cria mesa; nome repetido sem acento nem maiúscula é recusado; a removida libera o nome', async () => {
      const insert = (name: string, seats = 8) =>
        api.query(
          `INSERT INTO seating_tables (id, wedding_id, name, seats, updated_at)
           VALUES ($1, $2, $3, $4, now())`,
          [uuidV7(), s.weddingId, name, seats],
        );
      await asMember(juliana, async () => {
        await insert('Padrinhos');
        await rejects(
          `INSERT INTO seating_tables (id, wedding_id, name, seats, updated_at)
           VALUES ($1, $2, 'PADRÍNHOS', 8, now())`,
          [uuidV7(), s.weddingId],
          UNIQUE,
        );
        await api.query(`UPDATE seating_tables SET deleted_at = now() WHERE name = 'Padrinhos'`);
        await insert('padrinhos');
        for (const [name, seats] of [
          ['', 8],
          [' Mesa ', 8],
          ['x'.repeat(41), 8],
          ['Mesa 9', 0],
          ['Mesa 9', 51],
        ])
          await rejects(
            `INSERT INTO seating_tables (id, wedding_id, name, seats, updated_at)
             VALUES ($1, $2, $3, $4, now())`,
            [uuidV7(), s.weddingId, name, seats],
            CHECK,
          );
        await rejects('DELETE FROM seating_tables', [], DENIED);
      });
    });

    it('Modelo - a mesa é do mesmo casamento do convidado', async () => {
      await asMember(ana, () =>
        rejects(
          'UPDATE guests SET seating_table_id = $2 WHERE id = $1',
          [s.sandra, other.table],
          FOREIGN_KEY,
        ),
      );
    });

    it('417(3) - toda mudança da linha soma 1 na revisão do placar', async () => {
      const rev = async () =>
        (await db.guest.findUniqueOrThrow({ where: { id: s.baby } })).eventDayRev;
      const before = await rev();
      await db.guest.update({ where: { id: s.baby }, data: { checkedInAt: IN_WINDOW } });
      await db.guest.update({ where: { id: s.baby }, data: { checkedInAt: null } });
      expect(await rev()).toBe(before + 2);
    });

    it('RN03 - quem não tem vínculo não vê mesas nem acessos; a equipe só vê a própria linha', async () => {
      await asMember(bruno, async () => {
        expect(await count('seating_tables WHERE wedding_id = $1', [s.weddingId])).toBe(0);
        expect(await count('event_staff_accesses WHERE wedding_id = $1', [s.weddingId])).toBe(0);
      });
      await asMember(carla, async () => {
        expect(await rows('SELECT id FROM event_staff_accesses')).toEqual([{ id: s.staffAccess }]);
      });
    });

    it('RN03 - o convite nasce pendente e no nome de quem convida; aceitar não é pelo vínculo', async () => {
      const insert = `INSERT INTO event_staff_accesses
          (id, wedding_id, email, granted_by_user_id, token_hash, expires_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, now(), now())`;
      const params = (grantedBy: string) => [
        uuidV7(),
        s.weddingId,
        `${randomUUID()}@kore.local`,
        grantedBy,
        randomUUID(),
      ];
      await asMember(ana, async () => {
        expect((await api.query(insert, params(ana))).rowCount).toBe(1);
        await rejects(insert, params(juliana), RLS);
        await rejects(`UPDATE event_staff_accesses SET status = 'accepted'`, [], DENIED);
        await rejects(`UPDATE event_staff_accesses SET user_id = $1`, [ana], DENIED);
        await rejects('DELETE FROM event_staff_accesses', [], DENIED);
      });
    });

    it('RN03 - um ativo por e-mail em cada casamento; o revogado libera', async () => {
      const email = `${randomUUID()}@kore.local`;
      const first = await access(s.weddingId, { email });
      await expect(access(s.weddingId, { email: email.toUpperCase() })).rejects.toThrow();
      await db.eventStaffAccess.update({
        where: { id: first.id },
        data: { revokedAt: new Date() },
      });
      await expect(access(s.weddingId, { email })).resolves.toBeDefined();
    });

    it('RN11 - o suporte lê a equipe e as mesas do casamento da sessão, sem o hash do token e sem escrever', async () => {
      await asSupport(s.weddingId, async () => {
        expect(await count('seating_tables')).toBe(1);
        expect(await rows('SELECT id, email FROM event_staff_accesses')).not.toHaveLength(0);
        await rejects('SELECT token_hash FROM event_staff_accesses', [], DENIED);
        await rejects('UPDATE seating_tables SET seats = 9', [], DENIED);
      });
    });
  });

  describe('o expurgo (Mapa de mesas RN14; Equipe do evento RN13)', () => {
    it('apaga mesas, acessos e as chaves do site; o aceite da pessoa fica', async () => {
      const gone = await scenario(carla);
      await db.wedding.update({
        where: { id: gone.weddingId },
        data: { showTableOnSite: true, showQrOnSite: true },
      });
      await db.user.update({
        where: { id: carla },
        data: { eventStaffTermsVersion: '2026-12', eventStaffTermsAcceptedAt: new Date() },
      });

      await db.$transaction((tx) =>
        purgeWeddingData({ tx, weddingId: gone.weddingId, now: new Date() }),
      );

      const where = { where: { weddingId: gone.weddingId } };
      expect(
        await Promise.all([
          db.seatingTable.count(where),
          db.eventStaffAccess.count(where),
          db.guest.count(where),
        ]),
      ).toEqual([0, 0, 0]);
      expect(
        await db.wedding.findUniqueOrThrow({
          where: { id: gone.weddingId },
          select: { showTableOnSite: true, showQrOnSite: true },
        }),
      ).toEqual({ showTableOnSite: false, showQrOnSite: false });
      expect(
        (await db.user.findUniqueOrThrow({ where: { id: carla } })).eventStaffTermsVersion,
      ).toBe('2026-12');
    });
  });
});
