import { INestApplication } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60_000;

/** Meia-noite UTC daqui a `days` dias: a data do casamento. Com 0, a janela está aberta. */
const inDays = (days: number) =>
  new Date(`${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T00:00:00Z`);
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/**
 * A sessão da equipe do evento (Equipe do evento RN05, RN07 e RN12; decisões
 * 407, 417(1) e 461) e Meus casamentos (RN15; decisão 459(6)).
 */
describe('Equipe do evento: /me, sessão e rotas abertas (banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const send = (method: Method, url: string, cookie: string, body?: object) =>
    http()[method](url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  const me = (cookie: string) => http().get('/v1/me').set('Cookie', cookie);
  const accesses = async (cookie: string) =>
    (await me(cookie).expect(200)).body.eventStaffAccesses as {
      weddingId: string;
      state: string;
    }[];

  /** O casamento de Ana, com Juliana colaboradora, na data pedida. */
  async function wedding(days: number | null = 0) {
    const ana = await signedInUser({ app, name: 'Ana' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: days === null ? null : inDays(days) },
    });
    return { weddingId, ana, juliana };
  }

  /** Um acesso aceito por `userId`, convidado pela colaboradora ou por quem for dito. */
  const grant = async (
    weddingId: string,
    userId: string,
    grantedByUserId: string,
    data: { revokedAt?: Date } = {},
  ) =>
    (
      await db.eventStaffAccess.create({
        data: {
          weddingId,
          userId,
          email: `${randomUUID()}@kore.local`,
          grantedByUserId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + 30 * DAY),
          status: 'accepted',
          acceptedAt: daysAgo(20),
          ...data,
        },
      })
    ).id;

  /** Carla, só equipe, com um acesso no casamento daqui a `days` dias. */
  async function carlaOn(days: number | null = 0) {
    const w = await wedding(days);
    const carla = await signedInUser({ app, name: 'Carla Souza' });
    const accessId = await grant(w.weddingId, carla.userId, w.juliana.userId);
    return { ...w, carla, accessId };
  }

  /** Faz o login desta pessoa ter sido há `days` dias. */
  const loggedInDaysAgo = (userId: string, days: number) =>
    db.session.updateMany({ where: { userId }, data: { authenticatedAt: daysAgo(days) } });
  const openSessions = (userId: string) => db.session.count({ where: { userId, revokedAt: null } });

  describe('GET /v1/me (decisão 407(2))', () => {
    it('RN12 - traz o acesso aberto com o casal, a data e a cidade, e nada mais', async () => {
      const { weddingId, carla } = await carlaOn(0);
      await db.wedding.update({ where: { id: weddingId }, data: { timezone: 'America/Manaus' } });

      const response = await me(carla.cookie).expect(200);

      expect(response.body.profiles).toEqual([]);
      expect(response.body.memberships).toEqual([]);
      expect(response.body.eventStaffAccesses).toEqual([
        {
          weddingId,
          state: 'open',
          windowStart: expect.any(String),
          windowEnd: expect.any(String),
          wedding: {
            names: 'Ana & Marcos',
            eventDate: inDays(0).toISOString().slice(0, 10),
            timezone: 'America/Manaus',
            city: 'Campinas',
            state: 'SP',
          },
        },
      ]);
    });

    it('RN05 e RN10 - por vir, aberto e suspenso, na ordem em que abrem; o removido e o encerrado saem', async () => {
      const { carla, weddingId: open } = await carlaOn(0);
      const add = async (days: number | null, data: object = {}, revokedAt?: Date) => {
        const w = await wedding(days);
        await db.wedding.update({ where: { id: w.weddingId }, data });
        await grant(w.weddingId, carla.userId, w.ana.userId, { revokedAt });
        return w.weddingId;
      };
      const upcoming = await add(30);
      const blocked = await add(10, { blockedAt: new Date() });
      const deletion = await add(20, { deletionScheduledFor: new Date(Date.now() + 5 * DAY) });
      const dateless = await add(null);
      await add(-10);
      await add(5, {}, new Date());

      const found = await accesses(carla.cookie);

      expect(found.map(({ weddingId, state }) => [weddingId, state])).toEqual([
        [open, 'open'],
        [blocked, 'suspended'],
        [deletion, 'suspended'],
        [upcoming, 'upcoming'],
        [dateless, 'upcoming'],
      ]);
      expect(JSON.stringify(found)).not.toMatch(/block|deletion|reason/i);
    });

    it('RN07 - quem não é equipe recebe a lista vazia', async () => {
      const { ana } = await wedding();
      expect(await accesses(ana.cookie)).toEqual([]);
    });
  });

  describe('Fim da sessão de quem é só equipe (EE RN05; decisão 461)', () => {
    it('EE RN05 e 461(1) - a janela acaba depois do login: a sessão termina', async () => {
      const { carla } = await carlaOn(-4);
      await loggedInDaysAgo(carla.userId, 5);

      await me(carla.cookie).expect(401);

      expect(await openSessions(carla.userId)).toBe(0);
    });

    it('EE RN05 e 461(1) - removida depois do login: a sessão termina em qualquer rota', async () => {
      const { carla, ana, weddingId, accessId } = await carlaOn(0);
      await me(carla.cookie).expect(200);

      await send('delete', `/v1/weddings/${weddingId}/event-staff/${accessId}`, ana.cookie).expect(
        204,
      );

      await http().get('/v1/me/notification-preferences').set('Cookie', carla.cookie).expect(401);
      expect(await openSessions(carla.userId)).toBe(0);
    });

    it.each([
      ['o fim da janela', -10, undefined],
      ['a remoção', 0, daysAgo(2)],
    ])(
      '461(2) - o login depois de %s vale como conta sem perfil, e aceita um convite novo',
      async (_, days, revokedAt) => {
        const { carla, accessId } = await carlaOn(days);
        if (revokedAt)
          await db.eventStaffAccess.update({ where: { id: accessId }, data: { revokedAt } });

        // A sessão de agora é de depois do fim.
        expect(await accesses(carla.cookie)).toEqual([]);
        await me(carla.cookie).expect(200);

        const next = await wedding(30);
        const email = (await db.user.findUniqueOrThrow({ where: { id: carla.userId } })).email!;
        const token = randomBytes(32).toString('base64url');
        await db.eventStaffAccess.create({
          data: {
            weddingId: next.weddingId,
            email,
            grantedByUserId: next.ana.userId,
            tokenHash: createHash('sha256').update(token).digest('base64url'),
            expiresAt: new Date(Date.now() + DAY),
          },
        });
        await send('post', `/v1/event-staff-invitations/${token}/accept`, carla.cookie, {
          termsVersion: '2026-09',
          confidentialityVersion: '2026-12',
        }).expect(200);
        expect(await accesses(carla.cookie)).toEqual([
          expect.objectContaining({ weddingId: next.weddingId, state: 'upcoming' }),
        ]);
      },
    );

    it.each([
      ['por vir', 30, {}],
      ['aberto', 0, {}],
      ['suspenso com a janela por encerrar', 0, { blockedAt: new Date() }],
      ['num casamento sem data', null, {}],
    ])('461(3) e 417(1) - com um acesso %s, a sessão segue', async (_, days, data) => {
      const { carla } = await carlaOn(-10);
      const alive = await wedding(days);
      await db.wedding.update({ where: { id: alive.weddingId }, data });
      await grant(alive.weddingId, carla.userId, alive.ana.userId);
      await loggedInDaysAgo(carla.userId, 15);

      await me(carla.cookie).expect(200);
    });

    it('EE RN05 - quem tem vínculo ou perfil segue com a sessão e perde só o acesso', async () => {
      const { carla } = await carlaOn(-4);
      await seedWedding({ db, ownerId: carla.userId });
      const planner = await seedReferrer({ db, kind: 'planner', name: 'Bruno Reis' });
      const bruno = await signedInUser({ app, name: 'Bruno Reis' });
      await db.referrer.update({
        where: { userId: planner.userId },
        data: { userId: bruno.userId },
      });
      const past = await wedding(-4);
      await grant(past.weddingId, bruno.userId, past.ana.userId);

      for (const person of [carla, bruno]) {
        await loggedInDaysAgo(person.userId, 5);
        expect(await accesses(person.cookie)).toEqual([]);
      }
    });
  });

  describe('A lista fechada de rotas (RN07; decisão 407)', () => {
    /** Carla na janela, com um grupo de duas pessoas e uma mesa. */
    async function seated() {
      const w = await carlaOn(0);
      const party = await db.party.create({
        data: {
          weddingId: w.weddingId,
          name: 'Família Rocha',
          linkToken: randomBytes(16).toString('base64url'),
        },
      });
      const guest = async (name: string, data: object = {}) =>
        (
          await db.guest.create({
            data: { weddingId: w.weddingId, partyId: party.id, name, ...data },
          })
        ).id;
      const table = await db.seatingTable.create({
        data: { weddingId: w.weddingId, name: 'Mesa 1', seats: 8 },
      });
      return {
        ...w,
        tableId: table.id,
        sandra: await guest('Sandra'),
        davi: await guest('Davi', { rsvpStatus: 'declined' }),
        rui: await guest('Rui', { deletedAt: new Date() }),
      };
    }
    const seat = (cookie: string, weddingId: string, guestId: string, tableId: string | null) =>
      send('put', `/v1/weddings/${weddingId}/guests/${guestId}/seat`, cookie, { tableId });
    const tableOf = async (id: string) =>
      (await db.guest.findUniqueOrThrow({ where: { id } })).seatingTableId;

    it('RN06 - a equipe muda a pessoa de mesa e tira, com o papel dela no log', async () => {
      const s = await seated();

      await seat(s.carla.cookie, s.weddingId, s.sandra, s.tableId).expect(200);
      expect(await tableOf(s.sandra)).toBe(s.tableId);
      await seat(s.carla.cookie, s.weddingId, s.sandra, null).expect(200);
      expect(await tableOf(s.sandra)).toBeNull();

      const logs = await db.applicationLog.findMany({
        where: { weddingId: s.weddingId, actorUserId: s.carla.userId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      expect(logs.map(({ action }) => action)).toEqual(['guest.seated', 'guest.unseated']);
      expect(logs[0]?.data).toMatchObject({ actorRole: 'event_staff', toTableId: s.tableId });
    });

    it('MM RN10 - a linha do casal no log não leva o papel da equipe', async () => {
      const s = await seated();

      await seat(s.ana.cookie, s.weddingId, s.sandra, s.tableId).expect(200);

      const log = await db.applicationLog.findFirstOrThrow({
        where: { weddingId: s.weddingId, action: 'guest.seated' },
      });
      expect(JSON.stringify(log.data)).not.toContain('actorRole');
    });

    it('RN04 e RN06 - quem recusou não senta, e a lixeira não existe para a equipe', async () => {
      const s = await seated();

      expect(
        (await seat(s.carla.cookie, s.weddingId, s.davi, s.tableId).expect(409)).body.error,
      ).toBe('GUEST_DECLINED');
      await seat(s.carla.cookie, s.weddingId, s.rui, s.tableId).expect(404);
      await seat(s.carla.cookie, s.weddingId, s.sandra, randomUUID()).expect(404);
    });

    it('RN07 - mesas e chaves do site: 403 ACTION_NOT_ALLOWED', async () => {
      const s = await seated();
      const base = `/v1/weddings/${s.weddingId}`;
      for (const [method, url, body] of [
        ['post', `${base}/seating-tables`, { name: 'Mesa 2', seats: 4 }],
        ['patch', `${base}/seating-tables/${s.tableId}`, { seats: 4, version: 1 }],
        ['delete', `${base}/seating-tables/${s.tableId}`, undefined],
        ['patch', `${base}/event-day-settings`, { showQrOnSite: true }],
      ] as const) {
        const refused = await send(method, url, s.carla.cookie, body).expect(403);
        expect(refused.body.error).toBe('ACTION_NOT_ALLOWED');
      }
      expect(await db.seatingTable.count({ where: { weddingId: s.weddingId } })).toBe(1);
    });

    it('RN07 - em todas as outras rotas do casamento a equipe recebe 404', async () => {
      const s = await seated();
      const open = new Set([
        'put /v1/weddings/{weddingId}/guests/{guestId}/seat',
        'post /v1/weddings/{weddingId}/seating-tables',
        'patch /v1/weddings/{weddingId}/seating-tables/{tableId}',
        'delete /v1/weddings/{weddingId}/seating-tables/{tableId}',
        'patch /v1/weddings/{weddingId}/event-day-settings',
        // O Check-in (Check-in RN01; decisão 462, o lote).
        'post /v1/weddings/{weddingId}/check-in/lookup',
        'get /v1/weddings/{weddingId}/check-in/search',
        'get /v1/weddings/{weddingId}/check-in/parties/{partyId}',
        'get /v1/weddings/{weddingId}/check-in/tables',
        'put /v1/weddings/{weddingId}/guests/{guestId}/check-in',
        'delete /v1/weddings/{weddingId}/guests/{guestId}/check-in',
        'post /v1/weddings/{weddingId}/check-in/arrivals',
        'get /v1/weddings/{weddingId}/check-in',
        'get /v1/weddings/{weddingId}/check-in/lists',
      ]);
      const { paths } = JSON.parse(
        readFileSync(resolve(__dirname, '../../../openapi.json'), 'utf8'),
      ) as { paths: Record<string, Record<string, unknown>> };
      const routes = Object.entries(paths)
        .filter(([path]) => path.includes('{weddingId}') && !path.startsWith('/v1/admin/'))
        .flatMap(([path, methods]) =>
          Object.keys(methods).map((method) => ({ method: method as Method, path })),
        )
        .filter(({ method, path }) => !open.has(`${method} ${path}`));
      expect(routes.length).toBeGreaterThan(40);

      const stranger = await signedInUser({ app, name: 'Estranho' });
      const wrong: string[] = [];
      const validatedFirst: string[] = [];
      for (const { method, path } of routes) {
        const url = path
          .replace('{weddingId}', s.weddingId)
          .replace(/\{[^}]+\}/g, () => randomUUID());
        const body = method === 'get' ? undefined : {};
        const response = await send(method, url, s.carla.cookie, body);
        if (response.status === 404 && response.body.error === 'WEDDING_NOT_FOUND') continue;
        // Há rotas que validam o corpo antes de autorizar: a equipe recebe o
        // mesmo que um estranho.
        const outside = await send(method, url, stranger.cookie, body);
        if (response.status === 400 && outside.status === 400)
          validatedFirst.push(`${method} ${path}`);
        else wrong.push(`${method} ${path}: ${response.status} ${response.body.error}`);
      }
      expect(wrong).toEqual([]);
      expect(validatedFirst.length).toBeLessThanOrEqual(6);
    });

    it.each([
      ['fora da janela', async (s: Seated) => setWedding(s, { eventDate: inDays(30) })],
      ['com o casamento bloqueado', async (s: Seated) => setWedding(s, { blockedAt: new Date() })],
      [
        'com a exclusão agendada',
        async (s: Seated) =>
          setWedding(s, { deletionScheduledFor: new Date(Date.now() + 5 * DAY) }),
      ],
    ])(
      'RN07 - %s: sempre 404, também nas rotas que dariam 403, sem revelar o motivo',
      async (_, change) => {
        const s = await seated();
        await change(s);

        for (const call of [
          seat(s.carla.cookie, s.weddingId, s.sandra, s.tableId),
          send('post', `/v1/weddings/${s.weddingId}/seating-tables`, s.carla.cookie, {}),
        ])
          expect((await call.expect(404)).body.error).toBe('WEDDING_NOT_FOUND');
        expect(await tableOf(s.sandra)).toBeNull();
      },
    );
    type Seated = Awaited<ReturnType<typeof seated>>;
    const setWedding = (s: Seated, data: object) =>
      db.wedding.update({ where: { id: s.weddingId }, data });

    it('RN07 - a equipe de um casamento não entra em outro', async () => {
      const s = await seated();
      const other = await seated();

      await seat(s.carla.cookie, other.weddingId, other.sandra, other.tableId).expect(404);
      await seat(s.carla.cookie, s.weddingId, other.sandra, null).expect(404);
    });

    it('RN09 - removida, quem tem outro vínculo perde o acesso na hora', async () => {
      const s = await seated();
      await seedWedding({ db, ownerId: s.carla.userId });
      await seat(s.carla.cookie, s.weddingId, s.sandra, s.tableId).expect(200);

      await send(
        'delete',
        `/v1/weddings/${s.weddingId}/event-staff/${s.accessId}`,
        s.ana.cookie,
      ).expect(204);

      await seat(s.carla.cookie, s.weddingId, s.sandra, null).expect(404);
      expect(await tableOf(s.sandra)).toBe(s.tableId);
    });
  });

  describe('Meus casamentos', () => {
    async function planner(days: number | null) {
      const { userId } = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const juliana = await signedInUser({ app, name: 'Juliana Prado' });
      await db.referrer.update({ where: { userId }, data: { userId: juliana.userId } });
      const w = await wedding(days);
      await db.membership.create({
        data: { weddingId: w.weddingId, userId: juliana.userId, role: 'collaborator' },
      });
      const list = async () =>
        (await http().get('/v1/me/weddings').set('Cookie', juliana.cookie).expect(200)).body
          .weddings as { eventDayWindow: object | null }[];
      const detail = async () =>
        (
          await http()
            .get(`/v1/me/weddings/${w.weddingId}`)
            .set('Cookie', juliana.cookie)
            .expect(200)
        ).body as { hasInvitedEventStaff: boolean; eventDayWindow: object | null };
      return { ...w, planner: juliana, list, detail };
    }

    it('RN15 - o "Dia do evento" aparece só com a janela aberta, também no bloqueado', async () => {
      const today = await planner(0);
      const window = { start: expect.any(String), end: expect.any(String) };

      expect((await today.list())[0]?.eventDayWindow).toEqual(window);
      expect((await today.detail()).eventDayWindow).toEqual(window);
      await db.wedding.update({ where: { id: today.weddingId }, data: { blockedAt: new Date() } });
      expect((await today.list())[0]?.eventDayWindow).toEqual(window);

      for (const days of [10, -10, null])
        expect((await (await planner(days)).list())[0]?.eventDayWindow).toBeNull();
    });

    it('459(6) - hasInvitedEventStaff só com gente que ela convidou e ainda está de pé', async () => {
      const p = await planner(30);
      const guest = await signedInUser({ app, name: 'Carla Souza' });
      expect((await p.detail()).hasInvitedEventStaff).toBe(false);

      // Convidado pelo casal não conta.
      await grant(p.weddingId, guest.userId, p.ana.userId);
      expect((await p.detail()).hasInvitedEventStaff).toBe(false);
      const pending = await db.eventStaffAccess.create({
        data: {
          weddingId: p.weddingId,
          email: `${randomUUID()}@kore.local`,
          grantedByUserId: p.planner.userId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + DAY),
        },
      });
      expect((await p.detail()).hasInvitedEventStaff).toBe(true);
      // Vencido ou removido não cairia: já não vale.
      await db.eventStaffAccess.update({
        where: { id: pending.id },
        data: { expiresAt: daysAgo(1) },
      });
      expect((await p.detail()).hasInvitedEventStaff).toBe(false);
    });
  });
});
