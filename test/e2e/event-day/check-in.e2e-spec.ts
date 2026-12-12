import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import {
  CHECK_IN_STORE,
  type CheckInStore,
} from '@/modules/event-day/application/ports/check-in-store.port';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { RATE_LIMIT_CLOCK } from '@/shared/rate-limit/ip-failure-limit';
import { createTestApp } from '../support/harness/create-test-app';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';
import { seedReferrer } from '../support/factories/referrers';
import { seedReferrerWedding, seedWedding } from '../support/factories/weddings';
import { markAccountDeleted } from '../support/factories/deleted-accounts';

const APP_ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60_000;

/** Meia-noite UTC daqui a `days` dias: a data do casamento. Com 0, a janela está aberta. */
const inDays = (days: number) =>
  new Date(`${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T00:00:00Z`);

type Guest = { id: string; name: string | null };
type Method = 'post' | 'put' | 'delete';

interface PartyView {
  partyId: string;
  partyName: string;
  mode?: string;
  reason?: string | null;
  guests: {
    guestId: string;
    name: string | null;
    isPlusOne: boolean;
    rsvpStatus: string;
    table: { id: string; name: string } | null;
    checkedInAt: string | null;
    checkedInBy: { name: string | null; accountDeleted: boolean } | null;
  }[];
}

/** O Check-in (Check-in RN01 a RN17; decisões 406, 407, 417 e 462). */
describe('Check-in (banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  // Cada teste num minuto próprio do limite de falhas por IP.
  let limitClock = new Date(Date.now() - Math.floor(Math.random() * 1e9));

  beforeAll(async () => {
    app = await createTestApp({
      override: (builder) =>
        builder.overrideProvider(RATE_LIMIT_CLOCK).useValue({ now: () => limitClock }),
    });
    db = app.get(BackofficePrismaService);
  });

  beforeEach(() => {
    limitClock = new Date(limitClock.getTime() + 60_000);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const send = (method: Method, url: string, cookie: string, body?: object) =>
    http()[method](url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  const get = (url: string, cookie: string) => http().get(url).set('Cookie', cookie);
  const base = (weddingId: string) => `/v1/weddings/${weddingId}`;

  /**
   * O casamento publicado de Ana, hoje: Família Moreira (Luiz e Célia
   * confirmados na Mesa 7, Pedro pendente e uma vaga), Juliana colaboradora e
   * Carla na equipe.
   */
  async function party() {
    const ana = await signedInUser({ app, name: 'Ana' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const carla = await signedInUser({ app, name: 'Carla Souza' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    const moreira = (
      await send('post', `${base(weddingId)}/parties`, ana.cookie, {
        name: 'Família Moreira',
        guests: [{ name: 'Luiz' }, { name: 'Célia' }, { name: 'Pedro' }],
        plusOneSlots: 1,
      }).expect(201)
    ).body as { id: string; guests: Guest[] };
    const [luiz, celia, pedro, slot] = moreira.guests as [Guest, Guest, Guest, Guest];
    const table = (
      await send('post', `${base(weddingId)}/seating-tables`, ana.cookie, {
        name: 'Mesa 7',
        seats: 8,
      }).expect(201)
    ).body as { id: string };
    await db.guest.updateMany({
      where: { id: { in: [luiz.id, celia.id] } },
      data: { rsvpStatus: 'confirmed', respondedAt: new Date(), seatingTableId: table.id },
    });
    await db.wedding.update({
      where: { id: weddingId },
      data: { status: 'published', publishedAt: new Date(), eventDate: inDays(0) },
    });
    const access = await db.eventStaffAccess.create({
      data: {
        weddingId,
        userId: carla.userId,
        email: `${uuidV7()}@kore.local`,
        grantedByUserId: juliana.userId,
        tokenHash: uuidV7(),
        expiresAt: new Date(Date.now() + 30 * DAY),
        status: 'accepted',
        acceptedAt: new Date(),
      },
    });
    const { linkToken } = await db.party.findUniqueOrThrow({ where: { id: moreira.id } });
    return {
      weddingId,
      ana,
      juliana,
      carla,
      accessId: access.id,
      partyId: moreira.id,
      token: linkToken,
      tableId: table.id,
      luiz,
      celia,
      pedro,
      slot,
    };
  }
  type Party = Awaited<ReturnType<typeof party>>;

  const lookup = (p: Party, cookie: string, token = p.token) =>
    send('post', `${base(p.weddingId)}/check-in/lookup`, cookie, { token });
  const search = (p: Party, cookie: string, q: string) =>
    get(`${base(p.weddingId)}/check-in/search`, cookie).query({ q });
  const openParty = (p: Party, cookie: string, partyId = p.partyId) =>
    get(`${base(p.weddingId)}/check-in/parties/${partyId}`, cookie);
  const tables = (p: Party, cookie: string) => get(`${base(p.weddingId)}/check-in/tables`, cookie);
  const arrive = (p: Party, cookie: string, guestId: string, body: object = {}) =>
    send('put', `${base(p.weddingId)}/guests/${guestId}/check-in`, cookie, body);
  const undo = (p: Party, cookie: string, guestId: string, query = '') =>
    send('delete', `${base(p.weddingId)}/guests/${guestId}/check-in${query}`, cookie);
  const arrivals = (p: Party, cookie: string, guestIds: string[], body: object = {}) =>
    send('post', `${base(p.weddingId)}/check-in/arrivals`, cookie, { guestIds, ...body });
  const row = (guestId: string) => db.guest.findUniqueOrThrow({ where: { id: guestId } });
  const logs = (weddingId: string) =>
    db.applicationLog.findMany({
      where: { weddingId, action: { startsWith: 'guest.check' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  const setWedding = (p: Party, data: object) =>
    db.wedding.update({ where: { id: p.weddingId }, data });

  describe('o QR (RN06)', () => {
    it.each(['carla', 'ana', 'juliana'] as const)(
      'RN06 e RN09 - %s lê o grupo, com a resposta e a mesa de cada pessoa, sem contato',
      async (who) => {
        const p = await party();

        const response = await lookup(p, p[who].cookie).expect(200);
        const body = response.body as PartyView;

        expect(response.headers['cache-control']).toBe('no-store');
        expect(body).toMatchObject({
          partyId: p.partyId,
          partyName: 'Família Moreira',
          mode: 'live',
          reason: null,
        });
        const seven = { id: p.tableId, name: 'Mesa 7' };
        expect(body.guests).toEqual(
          [
            [p.luiz.id, 'Luiz', false, 'confirmed', seven],
            [p.celia.id, 'Célia', false, 'confirmed', seven],
            [p.pedro.id, 'Pedro', false, 'pending', null],
            [p.slot.id, null, true, 'pending', null],
          ].map(([guestId, name, isPlusOne, rsvpStatus, table]) => ({
            guestId,
            name,
            isPlusOne,
            rsvpStatus,
            table,
            checkedInAt: null,
            checkedInBy: null,
          })),
        );
      },
    );

    it('RN06 e decisão 481(1) - token com byte nulo é 400', async () => {
      const p = await party();

      const refused = await lookup(p, p.carla.cookie, 'a\u0000b').expect(400);

      expect(JSON.stringify(refused.body)).toContain('token');
    });

    it('RN06 - link regenerado, de outro casamento, grupo na lixeira e texto qualquer: o mesmo erro', async () => {
      const p = await party();
      const other = await party();
      const answers = [await lookup(p, p.carla.cookie, 'nao-existe').expect(404)];
      answers.push(await lookup(p, p.carla.cookie, other.token).expect(404));
      const renewed = randomBytes(16).toString('base64url');
      await db.party.update({ where: { id: p.partyId }, data: { linkToken: renewed } });
      answers.push(await lookup(p, p.carla.cookie, p.token).expect(404));
      await db.party.update({ where: { id: p.partyId }, data: { deletedAt: new Date() } });
      answers.push(await lookup(p, p.carla.cookie, renewed).expect(404));

      for (const { body } of answers)
        expect(body).toEqual({
          statusCode: 404,
          error: 'CHECK_IN_QR_INVALID',
          message: 'This QR code is not valid.',
        });
    });

    it('Equipe do evento RN04 (407(4)) - com os textos de uma versão antiga, a equipe usa o Check-in e nada é pedido', async () => {
      const p = await party();
      await db.user.update({
        where: { id: p.carla.userId },
        data: { termsVersion: '2025-01', eventStaffTermsVersion: '2025-01' },
      });

      await lookup(p, p.carla.cookie).expect(200);
      await arrive(p, p.carla.cookie, p.celia.id, { via: 'qr' }).expect(200);
    });

    it('RN06 - o token não vai ao log da aplicação', async () => {
      const p = await party();
      await lookup(p, p.carla.cookie).expect(200);
      await arrive(p, p.carla.cookie, p.celia.id, { via: 'qr' }).expect(200);

      const all = await db.applicationLog.findMany({ where: { weddingId: p.weddingId } });

      expect(JSON.stringify(all)).not.toContain(p.token);
    });

    it('RN06 - a 61ª leitura no minuto recebe 429, somando QR e busca', async () => {
      const p = await party();
      for (let i = 0; i < 30; i++) {
        await lookup(p, p.carla.cookie).expect(200);
        await search(p, p.carla.cookie, 'celia').expect(200);
      }

      expect((await lookup(p, p.carla.cookie).expect(429)).body.error).toBe('RATE_LIMITED');
      await search(p, p.carla.cookie, 'celia').expect(429);
      // O limite é por usuário, e abrir o grupo fica fora dele.
      await lookup(p, p.ana.cookie).expect(200);
      await openParty(p, p.carla.cookie).expect(200);
    });

    it('RN06 - 20 QR que não valem num minuto fecham o IP; os que valem não contam', async () => {
      const p = await party();
      for (let i = 0; i < 25; i++) await lookup(p, p.ana.cookie).expect(200);
      for (let i = 0; i < 20; i++) await lookup(p, p.carla.cookie, 'nao-existe').expect(404);

      expect((await lookup(p, p.juliana.cookie).expect(429)).body.error).toBe('RATE_LIMITED');
      limitClock = new Date(limitClock.getTime() + 60_000);
      await lookup(p, p.juliana.cookie).expect(200);
    });
  });

  describe('a busca, o grupo e as mesas (RN08 e RN11)', () => {
    it('RN08 - pelo nome, sem diferenciar acento, com o grupo e a mesa e sem contato', async () => {
      const p = await party();

      const response = await search(p, p.carla.cookie, 'celia').expect(200);

      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body.data).toEqual([
        {
          guestId: p.celia.id,
          partyId: p.partyId,
          name: 'Célia',
          partyName: 'Família Moreira',
          rsvpStatus: 'confirmed',
          tableName: 'Mesa 7',
          checkedInAt: null,
        },
      ]);
    });

    it('RN08 e decisão 481(1) - busca com byte nulo é 400', async () => {
      const p = await party();

      const refused = await search(p, p.carla.cookie, 'a\u0000b').expect(400);

      expect(JSON.stringify(refused.body)).toContain('"q"');
    });

    it('RN08 - pelo grupo traz todos, com a vaga sem nome, e a lixeira fica fora', async () => {
      const p = await party();
      await db.guest.update({ where: { id: p.pedro.id }, data: { deletedAt: new Date() } });

      const { data } = (await search(p, p.carla.cookie, ' moreira ').expect(200)).body as {
        data: { guestId: string }[];
      };

      expect(data.map(({ guestId }) => guestId)).toEqual([p.luiz.id, p.celia.id, p.slot.id]);
    });

    it('RN08 - até 20, e quem bate pelo próprio nome vem primeiro', async () => {
      const p = await party();
      await send('post', `${base(p.weddingId)}/parties`, p.ana.cookie, {
        name: 'Amigos da Célia',
        guests: Array.from({ length: 10 }, (_, i) => ({ name: `Amigo ${i}` })),
      }).expect(201);
      await send('post', `${base(p.weddingId)}/parties`, p.ana.cookie, {
        name: 'Zeca e Célia',
        guests: Array.from({ length: 10 }, (_, i) => ({ name: `Primo ${i}` })),
      }).expect(201);

      const { data } = (await search(p, p.carla.cookie, 'célia').expect(200)).body as {
        data: { guestId: string }[];
      };

      expect(data).toHaveLength(20);
      expect(data[0]?.guestId).toBe(p.celia.id);
    });

    it('RN08 - % e _ valem como texto, e uma letra só é recusada', async () => {
      const p = await party();

      expect((await search(p, p.carla.cookie, '%%').expect(200)).body.data).toEqual([]);
      expect((await search(p, p.carla.cookie, '__').expect(200)).body.data).toEqual([]);
      await search(p, p.carla.cookie, 'a').expect(400);
    });

    it('o grupo aberto pela busca vem no mesmo formato; o de outro casamento não existe', async () => {
      const p = await party();
      const other = await party();
      const read = (await lookup(p, p.carla.cookie).expect(200)).body as PartyView;
      const opened = (await openParty(p, p.carla.cookie).expect(200)).body as PartyView;

      expect({ ...opened, mode: 'live', reason: null }).toEqual(read);
      for (const id of [other.partyId, 'nao-e-uuid'])
        expect((await openParty(p, p.carla.cookie, id).expect(404)).body.error).toBe(
          'PARTY_NOT_FOUND',
        );
    });

    // Na equipe quem esconde a lixeira é a policy; no casal e na cerimonialista,
    // só o filtro da consulta.
    it.each(['carla', 'ana', 'juliana'] as const)(
      'RN06 e RN08 - para %s, a pessoa e o grupo na lixeira somem da busca, do grupo e do QR',
      async (who) => {
        const p = await party();
        const { cookie } = p[who];
        const found = async () =>
          (
            (await search(p, cookie, 'moreira').expect(200)).body as {
              data: { guestId: string }[];
            }
          ).data.map(({ guestId }) => guestId);
        const alive = [p.luiz.id, p.celia.id, p.slot.id];

        await db.guest.update({ where: { id: p.pedro.id }, data: { deletedAt: new Date() } });
        expect(await found()).toEqual(alive);
        for (const response of [
          await openParty(p, cookie).expect(200),
          await lookup(p, cookie).expect(200),
        ])
          expect((response.body as PartyView).guests.map(({ guestId }) => guestId)).toEqual(alive);

        // Só o grupo marcado: as pessoas dele não podem aparecer por fora.
        await db.party.update({ where: { id: p.partyId }, data: { deletedAt: new Date() } });
        expect(await found()).toEqual([]);
        expect((await openParty(p, cookie).expect(404)).body.error).toBe('PARTY_NOT_FOUND');
        expect((await lookup(p, cookie).expect(404)).body.error).toBe('CHECK_IN_QR_INVALID');
      },
    );

    it('RN11 - as mesas com os lugares ocupados, e a equipe muda de mesa', async () => {
      const p = await party();

      expect((await tables(p, p.carla.cookie).expect(200)).body).toEqual({
        data: [{ id: p.tableId, name: 'Mesa 7', seats: 8, occupied: 2 }],
      });
      await send('put', `${base(p.weddingId)}/guests/${p.luiz.id}/seat`, p.carla.cookie, {
        tableId: null,
      }).expect(200);
      expect((await tables(p, p.carla.cookie).expect(200)).body.data[0].occupied).toBe(1);
    });
  });

  describe('marcar e desfazer (RN09 e RN15)', () => {
    it('RN09 - grava a hora do servidor e quem marcou, sem mudar o RSVP nem a versão do grupo', async () => {
      const p = await party();
      const before = await db.party.findUniqueOrThrow({ where: { id: p.partyId } });

      const response = await arrive(p, p.carla.cookie, p.celia.id).expect(200);

      const after = await row(p.celia.id);
      expect(response.body).toEqual({
        guestId: p.celia.id,
        checkedInAt: after.checkedInAt?.toISOString(),
        checkedInBy: { name: 'Carla Souza', accountDeleted: false },
      });
      expect(after).toMatchObject({ checkedInByUserId: p.carla.userId, rsvpStatus: 'confirmed' });
      expect((await db.party.findUniqueOrThrow({ where: { id: p.partyId } })).version).toBe(
        before.version,
      );
    });

    it('RN09 - repetir mantém a primeira hora e quem marcou, sem erro e sem novo log', async () => {
      const p = await party();
      const first = await arrive(p, p.carla.cookie, p.celia.id).expect(200);

      const second = await arrive(p, p.ana.cookie, p.celia.id).expect(200);

      expect(second.body).toEqual(first.body);
      expect(await logs(p.weddingId)).toHaveLength(1);
    });

    it('RN09 - quatro celulares ao mesmo tempo: uma chegada, um log e a mesma resposta', async () => {
      const p = await party();
      const store = app.get<CheckInStore>(CHECK_IN_STORE, { strict: false });
      const mark = store.markArrived.bind(store);
      jest.spyOn(store, 'markArrived').mockImplementation(async (input) => {
        await new Promise((done) => setTimeout(done, 150));
        return mark(input);
      });

      const responses = await Promise.all(
        [p.carla, p.ana, p.juliana, p.carla].map((who) =>
          arrive(p, who.cookie, p.celia.id).expect(200),
        ),
      );

      expect(new Set(responses.map(({ body }) => JSON.stringify(body))).size).toBe(1);
      expect(await logs(p.weddingId)).toHaveLength(1);
    });

    it('RN09 - desfazer apaga a chegada, também quando não havia', async () => {
      const p = await party();
      await arrive(p, p.carla.cookie, p.celia.id).expect(200);

      await undo(p, p.carla.cookie, p.celia.id).expect(204);
      await undo(p, p.carla.cookie, p.celia.id).expect(204);

      expect(await row(p.celia.id)).toMatchObject({
        checkedInAt: null,
        checkedInByUserId: null,
      });
      expect((await logs(p.weddingId)).map(({ action }) => action)).toEqual([
        'guest.checked_in',
        'guest.check_in_undone',
      ]);
    });

    it('RN09 - o pendente e a vaga sem nome também chegam, com a resposta como estava', async () => {
      const p = await party();

      await arrive(p, p.carla.cookie, p.pedro.id).expect(200);
      await arrive(p, p.carla.cookie, p.slot.id).expect(200);

      for (const id of [p.pedro.id, p.slot.id])
        expect(await row(id)).toMatchObject({
          rsvpStatus: 'pending',
          checkedInByUserId: p.carla.userId,
        });
    });

    it('RN15 e decisão 462 - o log leva ids, a origem quando o app diz e o papel da equipe', async () => {
      const p = await party();
      await arrive(p, p.carla.cookie, p.celia.id, { via: 'qr' }).expect(200);
      await undo(p, p.ana.cookie, p.celia.id, '?via=search').expect(204);
      await arrive(p, p.ana.cookie, p.celia.id).expect(200);

      expect(
        (await logs(p.weddingId)).map(({ action, actorUserId, entityId, data }) => ({
          action,
          actorUserId,
          entityId,
          data,
        })),
      ).toEqual([
        {
          action: 'guest.checked_in',
          actorUserId: p.carla.userId,
          entityId: p.celia.id,
          data: { partyId: p.partyId, via: 'qr', actorRole: 'event_staff' },
        },
        {
          action: 'guest.check_in_undone',
          actorUserId: p.ana.userId,
          entityId: p.celia.id,
          data: { partyId: p.partyId, via: 'search' },
        },
        {
          action: 'guest.checked_in',
          actorUserId: p.ana.userId,
          entityId: p.celia.id,
          data: { partyId: p.partyId },
        },
      ]);
    });

    it('decisão 462 - a origem fora de qr e search é recusada', async () => {
      const p = await party();

      await arrive(p, p.carla.cookie, p.celia.id, { via: 'nfc' }).expect(400);
      await arrive(p, p.carla.cookie, p.celia.id, { via: null }).expect(400);
      await undo(p, p.carla.cookie, p.celia.id, '?via=nfc').expect(400);
      await arrivals(p, p.carla.cookie, [p.celia.id], { via: 'nfc' }).expect(400);
    });

    it('RN09 e decisão 462 - em lote, pela equipe: a regra e o log por pessoa', async () => {
      const p = await party();
      await arrive(p, p.ana.cookie, p.luiz.id).expect(200);
      const first = await row(p.luiz.id);
      await db.guest.update({ where: { id: p.pedro.id }, data: { deletedAt: new Date() } });
      const stranger = uuidV7();

      const response = await arrivals(
        p,
        p.carla.cookie,
        [p.luiz.id, p.celia.id, p.pedro.id, stranger],
        { via: 'qr' },
      ).expect(200);

      expect(response.body).toEqual({
        marked: [p.celia.id],
        skipped: [
          { guestId: p.luiz.id, reason: 'already_checked_in' },
          { guestId: p.pedro.id, reason: 'not_found' },
          { guestId: stranger, reason: 'not_found' },
        ],
      });
      expect((await row(p.luiz.id)).checkedInAt).toEqual(first.checkedInAt);
      expect((await row(p.celia.id)).checkedInByUserId).toBe(p.carla.userId);
      expect((await logs(p.weddingId)).map(({ entityId }) => entityId)).toEqual([
        p.luiz.id,
        p.celia.id,
      ]);
    });

    it('o lote pede de 1 a 200 ids sem repetir', async () => {
      const p = await party();

      await arrivals(p, p.carla.cookie, []).expect(400);
      await arrivals(p, p.carla.cookie, [p.celia.id, p.celia.id]).expect(400);
      await arrivals(
        p,
        p.carla.cookie,
        Array.from({ length: 201 }, () => uuidV7()),
      ).expect(400);
    });

    it('a pessoa de outro casamento, a da lixeira e o id torto: GUEST_NOT_FOUND', async () => {
      const p = await party();
      const other = await party();
      await db.guest.update({ where: { id: p.pedro.id }, data: { deletedAt: new Date() } });

      for (const id of [other.celia.id, p.pedro.id, 'nao-e-uuid']) {
        expect((await arrive(p, p.carla.cookie, id).expect(404)).body.error).toBe(
          'GUEST_NOT_FOUND',
        );
        await undo(p, p.ana.cookie, id).expect(404);
      }
      expect((await row(other.celia.id)).checkedInAt).toBeNull();
    });

    it('RN09 e RN17 - o grupo mostra a hora e quem marcou; sem a conta, o nome vem nulo', async () => {
      const p = await party();
      await arrive(p, p.carla.cookie, p.celia.id).expect(200);
      const celia = async () =>
        ((await openParty(p, p.juliana.cookie).expect(200)).body as PartyView).guests.find(
          ({ guestId }) => guestId === p.celia.id,
        );

      expect(await celia()).toMatchObject({
        checkedInAt: expect.any(String),
        checkedInBy: { name: 'Carla Souza', accountDeleted: false },
      });
      await db.guest.update({ where: { id: p.celia.id }, data: { checkedInByUserId: null } });
      expect(await celia()).toMatchObject({
        checkedInAt: expect.any(String),
        checkedInBy: { name: null, accountDeleted: false },
      });
    });
  });

  it('Conta RN11 - quem marcou com a conta excluída vem sem nome e com a marca, nas três leituras', async () => {
    const p = await party();
    await arrive(p, p.carla.cookie, p.celia.id).expect(200);
    await markAccountDeleted({ db, userId: p.carla.userId });
    const gone = { name: null, accountDeleted: true };
    const celia = (body: unknown) =>
      (body as PartyView).guests.find(({ guestId }) => guestId === p.celia.id)?.checkedInBy;

    expect(celia((await openParty(p, p.juliana.cookie).expect(200)).body)).toEqual(gone);
    expect(celia((await lookup(p, p.ana.cookie).expect(200)).body)).toEqual(gone);
    const again = await arrive(p, p.ana.cookie, p.celia.id).expect(200);
    expect(again.body.checkedInBy).toEqual(gone);
  });

  describe('quando grava (RN02, RN03 e RN12)', () => {
    const writes = (p: Party, cookie: string) => [
      () => arrive(p, cookie, p.celia.id),
      () => undo(p, cookie, p.celia.id),
      () => arrivals(p, cookie, [p.celia.id]),
    ];

    it.each([
      ['antes da janela', { eventDate: inDays(30) }, 'before_window'],
      ['depois da janela', { eventDate: inDays(-30) }, 'after_window'],
      ['sem data', { eventDate: null }, 'no_date'],
    ])(
      'RN02 e RN03 - %s: casal e cerimonialista leem em teste, nada grava e a equipe não entra',
      async (_, data, reason) => {
        const p = await party();
        await setWedding(p, data);

        for (const who of [p.ana, p.juliana]) {
          expect((await lookup(p, who.cookie).expect(200)).body).toMatchObject({
            mode: 'test',
            reason,
          });
          await search(p, who.cookie, 'celia').expect(200);
          for (const write of writes(p, who.cookie))
            expect((await write().expect(409)).body.error).toBe('CHECK_IN_CLOSED');
        }
        for (const call of [
          () => lookup(p, p.carla.cookie),
          () => search(p, p.carla.cookie, 'celia'),
          () => openParty(p, p.carla.cookie),
          () => tables(p, p.carla.cookie),
          ...writes(p, p.carla.cookie),
        ])
          expect((await call().expect(404)).body.error).toBe('WEDDING_NOT_FOUND');
        expect((await row(p.celia.id)).checkedInAt).toBeNull();
      },
    );

    it.each(['published', 'post_event', 'grace'] as const)(
      'RN02 - na janela, com o site %s, grava',
      async (status) => {
        const p = await party();
        await setWedding(p, { status });

        await arrive(p, p.juliana.cookie, p.celia.id).expect(200);
        await arrive(p, p.carla.cookie, p.luiz.id).expect(200);
      },
    );

    it.each([
      ['draft', 'draft'],
      ['expired', 'expired'],
    ] as const)(
      'RN02 e RN03 - na janela, com o site %s, todos leem em teste, a equipe também',
      async (status, reason) => {
        const p = await party();
        await setWedding(p, { status });

        for (const who of [p.juliana, p.carla]) {
          expect((await lookup(p, who.cookie).expect(200)).body).toMatchObject({
            mode: 'test',
            reason,
          });
          for (const write of writes(p, who.cookie))
            expect((await write().expect(409)).body.error).toBe('CHECK_IN_CLOSED');
        }
        expect((await row(p.celia.id)).checkedInAt).toBeNull();
      },
    );

    it.each([
      ['bloqueado', { blockedAt: new Date() }, 403, 'WEDDING_BLOCKED', 'blocked'],
      [
        'com a exclusão agendada',
        { deletionScheduledFor: new Date(Date.now() + 5 * DAY) },
        409,
        'WEDDING_DELETION_SCHEDULED',
        'deletion_scheduled',
      ],
    ])(
      'RN12 - %s: casal e cerimonialista leem o QR, a busca e o grupo, e não gravam',
      async (_, data, status, error, reason) => {
        const p = await party();
        await setWedding(p, data);

        for (const who of [p.ana, p.juliana]) {
          expect((await lookup(p, who.cookie).expect(200)).body).toMatchObject({
            mode: 'read_only',
            reason,
          });
          await search(p, who.cookie, 'celia').expect(200);
          await openParty(p, who.cookie).expect(200);
          await tables(p, who.cookie).expect(200);
          for (const write of writes(p, who.cookie))
            expect((await write().expect(status)).body.error).toBe(error);
        }
        // O acesso da equipe fica suspenso.
        await lookup(p, p.carla.cookie).expect(404);
        await arrive(p, p.carla.cookie, p.celia.id).expect(404);
        expect((await row(p.celia.id)).checkedInAt).toBeNull();
      },
    );

    it.each(['admin', 'support'] as const)(
      'RN12 - no Ver como o casal (%s), o leitor lê e não marca',
      async (role) => {
        const p = await party();
        await arrive(p, p.carla.cookie, p.luiz.id).expect(200);
        const staff = await staffUser({ app, role });
        await send('post', `/v1/admin/weddings/${p.weddingId}/support-sessions`, staff.cookie, {
          reason: 'Casal pediu ajuda na porta.',
        }).expect(201);

        const read = (await lookup(p, staff.cookie).expect(200)).body as PartyView;

        expect(read).toMatchObject({ mode: 'read_only', reason: 'support' });
        expect(read.guests[0]?.checkedInBy).toEqual({ name: 'Carla Souza', accountDeleted: false });
        await search(p, staff.cookie, 'celia').expect(200);
        await openParty(p, staff.cookie).expect(200);
        await tables(p, staff.cookie).expect(200);
        const score = (cookie: string) => get(`${base(p.weddingId)}/check-in`, cookie).expect(200);
        const seen = (await score(staff.cookie)).body as { revision: string };
        expect(seen).toMatchObject({ mode: 'read_only', reason: 'support', confirmedArrived: 1 });
        expect(seen.revision).toBe((await score(p.ana.cookie)).body.revision);
        for (const [kind, guest] of [
          ['arrived', p.luiz],
          ['missing', p.celia],
        ] as const) {
          const { body } = await get(`${base(p.weddingId)}/check-in/lists`, staff.cookie)
            .query({ kind })
            .expect(200);
          expect(body.data).toEqual([expect.objectContaining({ guestId: guest.id })]);
        }
        for (const write of writes(p, staff.cookie))
          expect((await write().expect(403)).body.error).toBe('SUPPORT_READ_ONLY');
        expect((await row(p.luiz.id)).checkedInAt).not.toBeNull();
        expect((await row(p.celia.id)).checkedInAt).toBeNull();
      },
    );

    it('RN16 - mudar a data mantém as chegadas', async () => {
      const p = await party();
      await arrive(p, p.carla.cookie, p.celia.id).expect(200);
      await setWedding(p, { eventDate: inDays(7) });

      const body = (await openParty(p, p.ana.cookie).expect(200)).body as PartyView;

      expect(body.guests.find(({ guestId }) => guestId === p.celia.id)?.checkedInAt).not.toBeNull();
    });
  });

  describe('o placar e as listas (RN10)', () => {
    const board = (p: Party, cookie: string, etag?: string) => {
      const call = get(`${base(p.weddingId)}/check-in`, cookie);
      return etag ? call.set('If-None-Match', etag) : call;
    };
    const list = (p: Party, cookie: string, query: object) =>
      get(`${base(p.weddingId)}/check-in/lists`, cookie).query(query);
    const names = async (p: Party, kind: 'arrived' | 'missing') =>
      (
        (await list(p, p.carla.cookie, { kind }).expect(200)).body.data as { guestId: string }[]
      ).map(({ guestId }) => guestId);

    it.each(['carla', 'ana', 'juliana'] as const)(
      'RN10 e 459(4) - %s vê o estado, o slug, o placar e a revisão',
      async (who) => {
        const p = await party();
        const { slug } = await db.wedding.findUniqueOrThrow({ where: { id: p.weddingId } });

        const response = await board(p, p[who].cookie).expect(200);

        expect(response.headers['cache-control']).toBe('private, no-cache');
        expect(response.headers.etag).toMatch(/^W\/".+"$/);
        expect(response.body).toEqual({
          slug,
          mode: 'live',
          reason: null,
          window: { start: expect.any(String), end: expect.any(String) },
          confirmedArrived: 0,
          confirmedTotal: 2,
          unconfirmedArrived: 0,
          revision: expect.any(String),
        });
      },
    );

    it('RN10 - pendente, recusado e vaga sem nome que chegam contam à parte', async () => {
      const p = await party();
      await db.guest.update({
        where: { id: p.pedro.id },
        data: { rsvpStatus: 'declined', respondedAt: new Date() },
      });
      // A vaga sem nome nunca é confirmada, mesmo com a resposta do grupo.
      await db.guest.update({
        where: { id: p.slot.id },
        data: { rsvpStatus: 'confirmed', respondedAt: new Date() },
      });
      await arrivals(p, p.carla.cookie, [p.luiz.id, p.pedro.id, p.slot.id]).expect(200);

      expect((await board(p, p.ana.cookie).expect(200)).body).toMatchObject({
        confirmedArrived: 1,
        confirmedTotal: 2,
        unconfirmedArrived: 2,
      });
    });

    // Como casal e cerimonialista, só o filtro da consulta esconde a lixeira.
    it.each(['carla', 'ana', 'juliana'] as const)(
      'RN10 - para %s, a pessoa e o grupo na lixeira saem do placar e das listas',
      async (who) => {
        const p = await party();
        const { cookie } = p[who];
        const listed = async (kind: 'arrived' | 'missing') =>
          (
            (await list(p, cookie, { kind }).expect(200)).body as { data: { guestId: string }[] }
          ).data.map(({ guestId }) => guestId);
        await arrivals(p, p.carla.cookie, [p.luiz.id, p.pedro.id]).expect(200);
        await db.guest.updateMany({
          where: { id: { in: [p.luiz.id, p.pedro.id] } },
          data: { deletedAt: new Date() },
        });

        expect((await board(p, cookie).expect(200)).body).toMatchObject({
          confirmedArrived: 0,
          confirmedTotal: 1,
          unconfirmedArrived: 0,
        });
        expect(await listed('arrived')).toEqual([]);
        expect(await listed('missing')).toEqual([p.celia.id]);

        // Só o grupo marcado: as pessoas dele não podem contar por fora.
        await db.party.update({ where: { id: p.partyId }, data: { deletedAt: new Date() } });
        expect((await board(p, cookie).expect(200)).body).toMatchObject({ confirmedTotal: 0 });
        expect(await listed('missing')).toEqual([]);
      },
    );

    it('RN10 e decisão 417(3) - com pessoa, grupo e mesa na lixeira, a revisão é a mesma para a equipe e o casal', async () => {
      const p = await party();
      const revision = async (cookie: string) =>
        (await board(p, cookie).expect(200)).body.revision as string;
      const same = async () =>
        expect(await revision(p.ana.cookie)).toBe(await revision(p.carla.cookie));
      const deletedAt = new Date();

      await db.guest.update({ where: { id: p.pedro.id }, data: { deletedAt } });
      await same();
      await db.seatingTable.update({ where: { id: p.tableId }, data: { deletedAt } });
      await same();
      await db.party.update({ where: { id: p.partyId }, data: { deletedAt } });
      await same();
    });

    it('RN10 - sem mudança é 304; marcar muda o ETag e a revisão', async () => {
      const p = await party();
      const first = await board(p, p.ana.cookie).expect(200);

      const same = await board(p, p.ana.cookie, first.headers.etag).expect(304);
      expect(same.text).toBe('');
      await arrive(p, p.carla.cookie, p.luiz.id).expect(200);

      const next = await board(p, p.ana.cookie, first.headers.etag).expect(200);
      expect(next.headers.etag).not.toBe(first.headers.etag);
      expect(next.body.revision).not.toBe(first.body.revision);
      expect(next.body.confirmedArrived).toBe(1);
    });

    it('RN10 e decisão 417(3) - desfazer e marcar de novo muda a revisão', async () => {
      const p = await party();
      await arrive(p, p.carla.cookie, p.luiz.id).expect(200);
      const before = await board(p, p.ana.cookie).expect(200);

      await undo(p, p.carla.cookie, p.luiz.id).expect(204);
      await arrive(p, p.carla.cookie, p.luiz.id).expect(200);

      const after = await board(p, p.ana.cookie, before.headers.etag).expect(200);
      expect(after.body.confirmedArrived).toBe(1);
      expect(after.body.revision).not.toBe(before.body.revision);
    });

    it('RN10 - mudar de mesa, a mesa e o grupo mudam a revisão, igual para a equipe e o casal', async () => {
      const p = await party();
      const revision = async () => {
        const ana = (await board(p, p.ana.cookie).expect(200)).body.revision as string;
        const carla = (await board(p, p.carla.cookie).expect(200)).body.revision as string;
        expect(carla).toBe(ana);
        return ana;
      };
      const seen = [await revision()];
      await send('put', `${base(p.weddingId)}/guests/${p.luiz.id}/seat`, p.carla.cookie, {
        tableId: null,
      }).expect(200);
      seen.push(await revision());
      await db.seatingTable.update({
        where: { id: p.tableId },
        data: { name: 'Padrinhos', version: { increment: 1 } },
      });
      seen.push(await revision());
      await db.party.update({
        where: { id: p.partyId },
        data: { name: 'Os Moreira', version: { increment: 1 } },
      });
      seen.push(await revision());

      expect(new Set(seen).size).toBe(4);
    });

    it('a janela que fecha muda o estado, e o ETag antigo não vira 304', async () => {
      const p = await party();
      const live = await board(p, p.ana.cookie).expect(200);

      await setWedding(p, { eventDate: inDays(-30) });

      const after = await board(p, p.ana.cookie, live.headers.etag).expect(200);
      expect(after.body).toMatchObject({
        mode: 'test',
        reason: 'after_window',
        revision: live.body.revision,
      });
      await board(p, p.carla.cookie).expect(404);
      await list(p, p.carla.cookie, { kind: 'arrived' }).expect(404);
    });

    it('RN02 e RN12 - sem data a janela é nula; bloqueado o casal lê o placar', async () => {
      const p = await party();
      await setWedding(p, { eventDate: null });
      expect((await board(p, p.juliana.cookie).expect(200)).body).toMatchObject({
        mode: 'test',
        reason: 'no_date',
        window: null,
      });
      await setWedding(p, { eventDate: inDays(0), blockedAt: new Date() });
      expect((await board(p, p.ana.cookie).expect(200)).body).toMatchObject({
        mode: 'read_only',
        reason: 'blocked',
      });
      await list(p, p.ana.cookie, { kind: 'missing' }).expect(200);
    });

    it('RN06 - o placar fica fora dos 60 por minuto', async () => {
      const p = await party();
      for (let i = 0; i < 61; i++) await board(p, p.carla.cookie).expect(200);
      await lookup(p, p.carla.cookie).expect(200);
    });

    it('RN10 - chegaram do mais recente; faltam só os confirmados, pelo grupo', async () => {
      const p = await party();
      await send('post', `${base(p.weddingId)}/parties`, p.ana.cookie, {
        name: 'Álvaro e Bia',
        guests: [{ name: 'Álvaro' }],
      }).expect(201);
      const alvaro = await db.guest.findFirstOrThrow({
        where: { weddingId: p.weddingId, name: 'Álvaro' },
      });
      await db.guest.update({
        where: { id: alvaro.id },
        data: { rsvpStatus: 'confirmed', respondedAt: new Date() },
      });

      // "Álvaro" antes de "Família": a ordem ignora o acento.
      expect(await names(p, 'missing')).toEqual([alvaro.id, p.luiz.id, p.celia.id]);
      await arrive(p, p.carla.cookie, p.celia.id).expect(200);
      await arrive(p, p.carla.cookie, p.pedro.id).expect(200);

      expect(await names(p, 'arrived')).toEqual([p.pedro.id, p.celia.id]);
      expect(await names(p, 'missing')).toEqual([alvaro.id, p.luiz.id]);
      const response = await list(p, p.carla.cookie, { kind: 'arrived' }).expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toEqual({
        nextCursor: null,
        data: [
          expect.objectContaining({ guestId: p.pedro.id, tableName: null }),
          {
            guestId: p.celia.id,
            partyId: p.partyId,
            name: 'Célia',
            partyName: 'Família Moreira',
            rsvpStatus: 'confirmed',
            tableName: 'Mesa 7',
            checkedInAt: expect.any(String),
          },
        ],
      });
    });

    it.each(['arrived', 'missing'] as const)(
      'RN10 - a lista %s pagina de 50 em 50, sem repetir nem pular',
      async (kind) => {
        const p = await party();
        await db.guest.updateMany({
          where: { weddingId: p.weddingId },
          data: { deletedAt: new Date() },
        });
        const ids: string[] = [];
        for (const name of ['Turma A', 'Turma B', 'Turma B']) {
          const created = await send('post', `${base(p.weddingId)}/parties`, p.ana.cookie, {
            name: `${name} ${ids.length}`,
            guests: Array.from({ length: 20 }, (_, i) => ({ name: `Pessoa ${i}` })),
          }).expect(201);
          ids.push(...(created.body as { guests: Guest[] }).guests.map(({ id }) => id));
        }
        // Mesma hora para todos: o desempate é pelo id.
        const at = new Date();
        await db.guest.updateMany({
          where: { id: { in: ids } },
          data: {
            rsvpStatus: 'confirmed',
            respondedAt: at,
            ...(kind === 'arrived' ? { checkedInAt: at } : {}),
          },
        });

        const first = (await list(p, p.carla.cookie, { kind }).expect(200)).body as {
          data: { guestId: string }[];
          nextCursor: string;
        };
        const second = (
          await list(p, p.carla.cookie, { kind, cursor: first.nextCursor }).expect(200)
        ).body as { data: { guestId: string }[]; nextCursor: string | null };

        expect(first.data).toHaveLength(50);
        expect(second.data).toHaveLength(10);
        expect(second.nextCursor).toBeNull();
        const seen = [...first.data, ...second.data].map(({ guestId }) => guestId);
        expect([...seen].sort()).toEqual([...ids].sort());
      },
    );

    it('RN10 e decisão 407(4) - a vaga sem nome confirmada não está em "faltam"', async () => {
      const p = await party();
      await db.guest.update({
        where: { id: p.slot.id },
        data: { rsvpStatus: 'confirmed', respondedAt: new Date() },
      });

      expect(await names(p, 'missing')).toEqual([p.luiz.id, p.celia.id]);
    });

    it.each([
      ['-271821-04-20T00:00:00.000Z'],
      ['-004714-01-01T00:00:00.000Z'],
      ['0000-01-01T00:00:00.000Z'],
    ])('o cursor com a data %s, que o banco não aceita, é 400 nas duas listas', async (at) => {
      const p = await party();
      const encode = (parts: string[]) => Buffer.from(JSON.stringify(parts)).toString('base64url');

      for (const [kind, cursor] of [
        ['arrived', encode(['arrived', at, p.luiz.id])],
        ['missing', encode(['missing', 'a', p.partyId, at, p.luiz.id])],
      ]) {
        const refused = await list(p, p.ana.cookie, { kind, cursor }).expect(400);
        expect(refused.body.errors).toEqual([
          { path: 'cursor', code: 'INVALID_CURSOR', params: {} },
        ]);
      }
    });

    it('a lista pede o tipo, e o cursor torto ou da outra lista é recusado', async () => {
      const p = await party();
      const other = Buffer.from(
        JSON.stringify(['arrived', new Date().toISOString(), p.luiz.id]),
      ).toString('base64url');

      await list(p, p.ana.cookie, {}).expect(400);
      await list(p, p.ana.cookie, { kind: 'todos' }).expect(400);
      for (const cursor of ['lixo', other]) {
        const refused = await list(p, p.ana.cookie, { kind: 'missing', cursor }).expect(400);
        expect(refused.body.errors).toEqual([
          { path: 'cursor', code: 'INVALID_CURSOR', params: {} },
        ]);
      }
    });
  });

  describe('quem (RN01)', () => {
    const all = (p: Party, cookie: string) => [
      () => lookup(p, cookie),
      () => search(p, cookie, 'celia'),
      () => openParty(p, cookie),
      () => tables(p, cookie),
      () => get(`${base(p.weddingId)}/check-in`, cookie),
      () => get(`${base(p.weddingId)}/check-in/lists?kind=missing`, cookie),
      () => arrive(p, cookie, p.celia.id),
      () => undo(p, cookie, p.celia.id),
      () => arrivals(p, cookie, [p.celia.id]),
    ];

    it('RN01 - sem vínculo nem acesso, e a equipe removida: WEDDING_NOT_FOUND em tudo', async () => {
      const p = await party();
      const stranger = await signedInUser({ app, name: 'Bruno' });
      await db.eventStaffAccess.update({
        where: { id: p.accessId },
        data: { revokedAt: new Date() },
      });
      // Com outro casamento, a sessão dela não cai.
      await seedWedding({ db, ownerId: p.carla.userId });

      for (const { cookie } of [stranger, p.carla])
        for (const call of all(p, cookie))
          expect((await call().expect(404)).body.error).toBe('WEDDING_NOT_FOUND');
      expect((await row(p.celia.id)).checkedInAt).toBeNull();
    });

    it('RN01 - o vendedor não faz o Dia do evento: ACTION_NOT_ALLOWED', async () => {
      const p = await party();
      const seller = await seedReferrer({ db, kind: 'seller', name: 'Vendas' });
      const { weddingId } = await seedReferrerWedding({
        db,
        referrerUserId: seller.userId,
        referrerKind: 'seller',
      });
      const cookie = await openSession({ app, userId: seller.userId });

      for (const call of all({ ...p, weddingId }, cookie))
        expect((await call().expect(403)).body.error).toBe('ACTION_NOT_ALLOWED');
    });
  });
});
