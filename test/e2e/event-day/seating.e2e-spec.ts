import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  SEATING_STORE,
  type SeatingStore,
} from '@/modules/event-day/application/ports/seating-store.port';
import { PurgeTrash } from '@/modules/guests/application/trash/purge-trash.use-case';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';
import { seedReferrer } from '../support/factories/referrers';
import { seedReferrerWedding, seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60_000;

interface Table {
  id: string;
  name: string;
  seats: number;
  occupied: number;
  version: number;
}
interface Map_ {
  tables: Table[];
  guests: { guestId: string; name: string | null; tableId: string | null; rsvpStatus: string }[];
  attention: { guestId: string; name: string | null; reason: string; tableId: string }[];
  totals: { seated: number; unseated: number; freeSeats: number };
  settings: { showTableOnSite: boolean; showQrOnSite: boolean };
}
type Guest = { id: string; name: string | null };

/** O Mapa de mesas (Mapa de mesas RN01 a RN10; decisões 406 a 410). */
describe('Mapa de mesas (banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const send = (
    method: 'post' | 'patch' | 'put' | 'delete',
    url: string,
    cookie: string,
    body?: object,
  ) => http()[method](url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  const base = (weddingId: string) => `/v1/weddings/${weddingId}`;

  async function wedding() {
    const ana = await signedInUser({ app, name: 'Ana' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    return { weddingId, ana, juliana };
  }

  /** Família Moreira (Luiz, Célia, Pedro e uma vaga) e Gabriel num grupo só dele. */
  async function seeded() {
    const w = await wedding();
    const party = async (name: string, guests: string[], plusOneSlots = 0) =>
      (
        await send('post', `${base(w.weddingId)}/parties`, w.ana.cookie, {
          name,
          guests: guests.map((guest) => ({ name: guest })),
          plusOneSlots,
        }).expect(201)
      ).body as { id: string; guests: Guest[] };
    const moreira = await party('Família Moreira', ['Luiz', 'Célia', 'Pedro'], 1);
    const solo = await party('Gabriel e Bia', ['Gabriel', 'Bia']);
    const [luiz, celia, pedro, slot] = moreira.guests as [Guest, Guest, Guest, Guest];
    const [gabriel, bia] = solo.guests as [Guest, Guest];
    return { ...w, moreira, solo, luiz, celia, pedro, slot, gabriel, bia };
  }

  const getMap = async (cookie: string, weddingId: string) =>
    (
      await http()
        .get(`${base(weddingId)}/seating`)
        .set('Cookie', cookie)
        .expect(200)
    ).body as Map_;
  const createTable = (cookie: string, weddingId: string, body: object) =>
    send('post', `${base(weddingId)}/seating-tables`, cookie, body);
  const table = async (cookie: string, weddingId: string, name = 'Mesa 4', seats = 8) =>
    (await createTable(cookie, weddingId, { name, seats }).expect(201)).body as Table;
  const editTable = (cookie: string, weddingId: string, tableId: string, body: object) =>
    send('patch', `${base(weddingId)}/seating-tables/${tableId}`, cookie, body);
  const removeTable = (cookie: string, weddingId: string, tableId: string) =>
    send('delete', `${base(weddingId)}/seating-tables/${tableId}`, cookie);
  const seat = (cookie: string, weddingId: string, guestId: string, tableId: string | null) =>
    send('put', `${base(weddingId)}/guests/${guestId}/seat`, cookie, { tableId });
  const assign = (cookie: string, weddingId: string, guestIds: string[], tableId: string | null) =>
    send('post', `${base(weddingId)}/seating/assignments`, cookie, { guestIds, tableId });
  const acknowledge = (cookie: string, weddingId: string, guestId: string) =>
    send('post', `${base(weddingId)}/guests/${guestId}/seat/acknowledge`, cookie);
  const settings = (cookie: string, weddingId: string, body: object) =>
    send('patch', `${base(weddingId)}/event-day-settings`, cookie, body);
  const trashGuest = (cookie: string, weddingId: string, guestId: string) =>
    send('delete', `${base(weddingId)}/guests/${guestId}`, cookie).expect(200);
  const restore = (cookie: string, weddingId: string, type: string, id: string) =>
    send('post', `${base(weddingId)}/trash/restore`, cookie, { type, id }).expect(200);
  const decline = (guestId: string) =>
    db.guest.update({
      where: { id: guestId },
      data: { rsvpStatus: 'declined', respondedAt: new Date() },
    });
  const row = (guestId: string) => db.guest.findUniqueOrThrow({ where: { id: guestId } });
  const logs = (weddingId: string, prefix: string) =>
    db.applicationLog.findMany({
      where: { weddingId, action: { startsWith: prefix } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

  describe('As mesas (RN03, RN06, RN08)', () => {
    it('RN03 - cria com o nome limpo, em ordem natural, e o log leva só ids', async () => {
      const { weddingId, ana, juliana } = await wedding();
      await table(ana.cookie, weddingId, 'Mesa 10');
      const two = await table(juliana.cookie, weddingId, '  Mesa   2 ');
      await table(ana.cookie, weddingId, 'Padrinhos', 12);

      expect(two).toEqual({ id: two.id, name: 'Mesa 2', seats: 8, occupied: 0, version: 1 });
      const map = await getMap(ana.cookie, weddingId);
      expect(map.tables.map(({ name }) => name)).toEqual(['Mesa 2', 'Mesa 10', 'Padrinhos']);
      expect(map.totals).toEqual({ seated: 0, unseated: 0, freeSeats: 28 });
      expect(map.settings).toEqual({ showTableOnSite: false, showQrOnSite: false });
      const created = await logs(weddingId, 'seating_table.');
      expect(created).toHaveLength(3);
      expect(JSON.stringify(created)).not.toContain('Padrinhos');
    });

    it.each([
      [{ name: '', seats: 8 }],
      [{ name: '   ', seats: 8 }],
      [{ name: 'x'.repeat(41), seats: 8 }],
      [{ name: 'Mesa 1', seats: 0 }],
      [{ name: 'Mesa 1', seats: 51 }],
      [{ name: 'Mesa 1', seats: 1.5 }],
      [{ name: null, seats: 8 }],
      [{ name: 'Mesa 1' }],
    ])('RN03 - recusa %j com 400', async (body) => {
      const { weddingId, ana } = await wedding();
      await createTable(ana.cookie, weddingId, body).expect(400);
    });

    it('RN03 - o nome não repete, sem diferenciar maiúscula nem acento, ao criar e ao editar', async () => {
      const { weddingId, ana } = await wedding();
      const family = await table(ana.cookie, weddingId, 'Família');
      const other = await table(ana.cookie, weddingId, 'Amigos');

      const created = await createTable(ana.cookie, weddingId, {
        name: 'FAMILIA',
        seats: 4,
      }).expect(409);
      expect(created.body.error).toBe('TABLE_NAME_TAKEN');
      const renamed = await editTable(ana.cookie, weddingId, other.id, {
        name: 'familia',
        version: 1,
      }).expect(409);
      expect(renamed.body.error).toBe('TABLE_NAME_TAKEN');
      // A própria mesa pode trocar a caixa do nome.
      await editTable(ana.cookie, weddingId, family.id, { name: 'FAMÍLIA', version: 1 }).expect(
        200,
      );
    });

    it('RN03 - o nome de uma mesa removida fica livre', async () => {
      const { weddingId, ana } = await wedding();
      const old = await table(ana.cookie, weddingId);
      await removeTable(ana.cookie, weddingId, old.id).expect(204);

      await table(ana.cookie, weddingId);
    });

    // Quatro juntos: com dois, os pedidos não se cruzam e o teste passa sem a trava.
    it('RN03 - a edição usa a versão: de quatro ao mesmo tempo, só uma grava', async () => {
      const { weddingId, ana, juliana } = await wedding();
      const four = await table(ana.cookie, weddingId);

      // O atraso fica entre a leitura da versão e a gravação: sem a trava, todos
      // leem a versão 1 mesmo com a aplicação já aquecida pelos outros testes.
      const store = app.get<SeatingStore>(SEATING_STORE);
      const original = store.nameTaken.bind(store);
      const slow = jest.spyOn(store, 'nameTaken').mockImplementation(async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return original(input);
      });

      const answers = await Promise.all(
        [ana, juliana, ana, juliana].map(({ cookie }, index) =>
          editTable(cookie, weddingId, four.id, { seats: 9 + index, version: 1 }),
        ),
      ).finally(() => slow.mockRestore());

      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409]);
      expect(
        answers
          .filter(({ status }) => status === 409)
          .map(({ body }) => (body as { error: string }).error),
      ).toEqual(Array(3).fill('SEATING_TABLE_VERSION_CONFLICT'));
      const [saved] = (await getMap(ana.cookie, weddingId)).tables;
      expect(saved?.version).toBe(2);
    });

    it.each(['name', 'seats', 'version'])('RN03 - editar com %s nulo é 400', async (field) => {
      const { weddingId, ana } = await wedding();
      const four = await table(ana.cookie, weddingId);

      await editTable(ana.cookie, weddingId, four.id, { version: 1, [field]: null }).expect(400);
    });

    it('RN03 - até 100 mesas, também com quatro pedidos juntos pela última', async () => {
      const { weddingId, ana, juliana } = await wedding();
      await db.seatingTable.createMany({
        data: Array.from({ length: 99 }, (_, index) => ({
          id: uuidV7(),
          weddingId,
          name: `Mesa ${index + 1}`,
          seats: 8,
        })),
      });

      const answers = await Promise.all(
        [ana, juliana, ana, juliana].map(({ cookie }, index) =>
          createTable(cookie, weddingId, { name: `Nova ${index}`, seats: 8 }),
        ),
      );

      expect(answers.map(({ status }) => status).sort()).toEqual([201, 409, 409, 409]);
      expect(
        answers
          .filter(({ status }) => status === 409)
          .map(({ body }) => (body as { error: string }).error),
      ).toEqual(Array(3).fill('TABLE_LIMIT_REACHED'));
      expect(await db.seatingTable.count({ where: { weddingId, deletedAt: null } })).toBe(100);
    });

    it('RN08 - remover tira todos da mesa, também o recusado e o da lixeira, e é exclusão lógica', async () => {
      const { weddingId, ana, luiz, celia, gabriel } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await assign(ana.cookie, weddingId, [luiz.id, celia.id, gabriel.id], four.id).expect(200);
      await decline(celia.id);
      await trashGuest(ana.cookie, weddingId, gabriel.id);

      await removeTable(ana.cookie, weddingId, four.id).expect(204);

      for (const guest of [luiz, celia, gabriel])
        expect((await row(guest.id)).seatingTableId).toBeNull();
      const stored = await db.seatingTable.findUniqueOrThrow({ where: { id: four.id } });
      expect(stored.deletedAt).not.toBeNull();
      const map = await getMap(ana.cookie, weddingId);
      expect(map.tables).toEqual([]);
      expect(map.attention).toEqual([]);
      const [removed] = await logs(weddingId, 'seating_table.removed');
      expect(removed?.data).toEqual({ unseated: 3 });
      const again = await removeTable(ana.cookie, weddingId, four.id).expect(404);
      expect(again.body.error).toBe('SEATING_TABLE_NOT_FOUND');
    });

    it('RN08 - remover e sentar ao mesmo tempo não deixa ninguém numa mesa removida', async () => {
      const { weddingId, ana, juliana, luiz } = await seeded();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const target = await table(ana.cookie, weddingId, `Mesa ${attempt}`);
        const [removed, seated] = await Promise.all([
          removeTable(ana.cookie, weddingId, target.id),
          seat(juliana.cookie, weddingId, luiz.id, target.id),
        ]);
        expect(removed.status).toBe(204);
        expect([200, 404]).toContain(seated.status);
        expect((await row(luiz.id)).seatingTableId).toBeNull();
      }
    });

    it('RN08 - a mesa removida sai de vez depois de 30 dias, fora do casamento bloqueado', async () => {
      const { weddingId, ana } = await wedding();
      const blocked = await wedding();
      const old = await table(ana.cookie, weddingId, 'Antiga');
      const recent = await table(ana.cookie, weddingId, 'Recente');
      const kept = await table(blocked.ana.cookie, blocked.weddingId, 'Antiga');
      const long = new Date(Date.now() - 40 * DAY);
      await db.seatingTable.updateMany({
        where: { id: { in: [old.id, kept.id] } },
        data: { deletedAt: long },
      });
      await db.seatingTable.update({ where: { id: recent.id }, data: { deletedAt: new Date() } });
      await db.wedding.update({
        where: { id: blocked.weddingId },
        data: { blockedAt: new Date() },
      });

      await worker.get(PurgeTrash).execute({ now: new Date() });

      const left = await db.seatingTable.findMany({
        where: { id: { in: [old.id, recent.id, kept.id] } },
        select: { id: true },
      });
      expect(left.map(({ id }) => id).sort()).toEqual([recent.id, kept.id].sort());
    });
  });

  describe('Sentar (RN04, RN05, RN06, RN10)', () => {
    it('RN04 e RN10 - senta o confirmado, o pendente e a vaga sem nome, sem subir a versão do grupo', async () => {
      const { weddingId, ana, moreira, luiz, slot } = await seeded();
      const four = await table(ana.cookie, weddingId);
      const before = await db.party.findUniqueOrThrow({ where: { id: moreira.id } });

      const response = await seat(ana.cookie, weddingId, luiz.id, four.id).expect(200);
      await seat(ana.cookie, weddingId, slot.id, four.id).expect(200);

      expect(response.body).toEqual({ guestId: luiz.id, tableId: four.id });
      const map = await getMap(ana.cookie, weddingId);
      expect(map.guests.find(({ guestId }) => guestId === slot.id)).toEqual({
        guestId: slot.id,
        partyId: moreira.id,
        partyName: 'Família Moreira',
        name: null,
        rsvpStatus: 'pending',
        isPlusOne: true,
        ageGroup: null,
        tableId: four.id,
      });
      expect(map.tables[0]?.occupied).toBe(2);
      expect(map.totals).toEqual({ seated: 2, unseated: 4, freeSeats: 6 });
      const after = await db.party.findUniqueOrThrow({ where: { id: moreira.id } });
      expect(after.version).toBe(before.version);
    });

    it('RN06 - o bebê não conta, quem não tem faixa conta, e passar dos lugares só avisa', async () => {
      const { weddingId, ana, luiz, celia, pedro } = await seeded();
      const small = await table(ana.cookie, weddingId, 'Mesa 1', 1);
      await db.guest.update({ where: { id: pedro.id }, data: { ageGroup: 'baby' } });

      await assign(ana.cookie, weddingId, [luiz.id, celia.id, pedro.id], small.id).expect(200);

      const map = await getMap(ana.cookie, weddingId);
      expect(map.tables[0]).toMatchObject({ seats: 1, occupied: 2 });
      expect(map.totals.freeSeats).toBe(0);
    });

    it('RN05 - mudar e tirar são repetíveis, a última vale, e o log diz de onde para onde', async () => {
      const { weddingId, ana, moreira, luiz } = await seeded();
      const one = await table(ana.cookie, weddingId, 'Mesa 1');
      const two = await table(ana.cookie, weddingId, 'Mesa 2');

      await seat(ana.cookie, weddingId, luiz.id, one.id).expect(200);
      await seat(ana.cookie, weddingId, luiz.id, one.id).expect(200);
      await seat(ana.cookie, weddingId, luiz.id, two.id).expect(200);
      await seat(ana.cookie, weddingId, luiz.id, null).expect(200);
      await seat(ana.cookie, weddingId, luiz.id, null).expect(200);

      const entries = await logs(weddingId, 'guest.');
      expect(
        entries
          .filter(({ action }) => action !== 'guest.created')
          .map(({ action, entityId, data }) => [action, entityId, data]),
      ).toEqual([
        ['guest.seated', luiz.id, { partyId: moreira.id, fromTableId: null, toTableId: one.id }],
        ['guest.seated', luiz.id, { partyId: moreira.id, fromTableId: one.id, toTableId: two.id }],
        ['guest.unseated', luiz.id, { partyId: moreira.id, fromTableId: two.id, toTableId: null }],
      ]);
      expect(JSON.stringify(entries)).not.toContain('Luiz');
    });

    it('RN05 - duas pessoas sentando a mesma ao mesmo tempo: as duas recebem 200 e uma mesa fica', async () => {
      const { weddingId, ana, juliana, luiz } = await seeded();
      const one = await table(ana.cookie, weddingId, 'Mesa 1');
      const two = await table(ana.cookie, weddingId, 'Mesa 2');

      const answers = await Promise.all([
        seat(ana.cookie, weddingId, luiz.id, one.id),
        seat(juliana.cookie, weddingId, luiz.id, two.id),
      ]);

      expect(answers.map(({ status }) => status)).toEqual([200, 200]);
      expect([one.id, two.id]).toContain((await row(luiz.id)).seatingTableId);
    });

    it('RN04 - o recusado não senta nem muda, mas sai da mesa', async () => {
      const { weddingId, ana, luiz } = await seeded();
      const one = await table(ana.cookie, weddingId, 'Mesa 1');
      const two = await table(ana.cookie, weddingId, 'Mesa 2');
      await seat(ana.cookie, weddingId, luiz.id, one.id).expect(200);
      await decline(luiz.id);

      const refused = await seat(ana.cookie, weddingId, luiz.id, two.id).expect(409);

      expect(refused.body.error).toBe('GUEST_DECLINED');
      await seat(ana.cookie, weddingId, luiz.id, null).expect(200);
      expect((await row(luiz.id)).seatingTableId).toBeNull();
    });

    it('RN04 - quem está na lixeira não senta (GUEST_NOT_FOUND), mas sai da mesa', async () => {
      const { weddingId, ana, gabriel } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await seat(ana.cookie, weddingId, gabriel.id, four.id).expect(200);
      await trashGuest(ana.cookie, weddingId, gabriel.id);

      const refused = await seat(ana.cookie, weddingId, gabriel.id, four.id).expect(404);

      expect(refused.body.error).toBe('GUEST_NOT_FOUND');
      await seat(ana.cookie, weddingId, gabriel.id, null).expect(200);
      expect((await row(gabriel.id)).seatingTableId).toBeNull();
    });

    it('RN04 - em lote, senta quem pode e devolve o motivo dos outros', async () => {
      const { weddingId, ana, luiz, celia, gabriel, pedro } = await seeded();
      const four = await table(ana.cookie, weddingId);
      const foreign = await seeded();
      await decline(celia.id);
      await trashGuest(ana.cookie, weddingId, gabriel.id);
      const unknown = randomUUID();

      const response = await assign(
        ana.cookie,
        weddingId,
        [luiz.id, celia.id, gabriel.id, unknown, foreign.pedro.id, pedro.id],
        four.id,
      ).expect(200);

      expect(response.body).toEqual({
        seated: [luiz.id, pedro.id],
        skipped: [
          { guestId: celia.id, reason: 'declined' },
          { guestId: gabriel.id, reason: 'trashed' },
          { guestId: unknown, reason: 'not_found' },
          { guestId: foreign.pedro.id, reason: 'not_found' },
        ],
      });
      expect((await row(foreign.pedro.id)).seatingTableId).toBeNull();
      expect(await logs(weddingId, 'guest.seated')).toHaveLength(2);
      const unseated = await assign(ana.cookie, weddingId, [luiz.id, celia.id], null).expect(200);
      expect(unseated.body).toEqual({ seated: [luiz.id, celia.id], skipped: [] });
    });

    it('RN04 - a mesa ou a pessoa de outro casamento não existe', async () => {
      const { weddingId, ana, luiz } = await seeded();
      const mine = await table(ana.cookie, weddingId);
      const other = await seeded();
      const theirs = await table(other.ana.cookie, other.weddingId);

      for (const [guestId, tableId, error] of [
        [luiz.id, theirs.id, 'SEATING_TABLE_NOT_FOUND'],
        [other.luiz.id, mine.id, 'GUEST_NOT_FOUND'],
        [other.luiz.id, null, 'GUEST_NOT_FOUND'],
        ['nao-e-uuid', mine.id, 'GUEST_NOT_FOUND'],
      ] as const) {
        const refused = await seat(ana.cookie, weddingId, guestId, tableId).expect(404);
        expect(refused.body.error).toBe(error);
      }
      await assign(ana.cookie, weddingId, [luiz.id], theirs.id).expect(404);
      await editTable(ana.cookie, weddingId, theirs.id, { seats: 2, version: 1 }).expect(404);
      await removeTable(ana.cookie, weddingId, theirs.id).expect(404);
    });

    it.each([
      [{}],
      [{ tableId: 'mesa' }],
      [{ tableId: null, guestIds: [] }],
      [{ tableId: null, guestIds: Array.from({ length: 201 }, () => randomUUID()) }],
      [{ tableId: null, guestIds: null }],
    ])('RN05 - o lote recusa um corpo inválido com 400 (%#)', async (body) => {
      const { weddingId, ana } = await wedding();
      await send('post', `${base(weddingId)}/seating/assignments`, ana.cookie, body).expect(400);
    });
  });

  describe('Precisa de atenção (RN07)', () => {
    it('RN07 - mudar de grupo mantém a mesa', async () => {
      const { weddingId, ana, solo, luiz } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await seat(ana.cookie, weddingId, luiz.id, four.id).expect(200);

      await send('post', `${base(weddingId)}/guests/${luiz.id}/move`, ana.cookie, {
        partyId: solo.id,
      }).expect(200);

      const map = await getMap(ana.cookie, weddingId);
      expect(map.guests.find(({ guestId }) => guestId === luiz.id)).toMatchObject({
        partyId: solo.id,
        tableId: four.id,
      });
      expect(map.tables[0]?.occupied).toBe(1);
    });

    it('RN06 - a vaga apagada sai da mesa', async () => {
      const { weddingId, ana, moreira, luiz, slot } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await assign(ana.cookie, weddingId, [luiz.id, slot.id], four.id).expect(200);

      await send('patch', `${base(weddingId)}/parties/${moreira.id}`, ana.cookie, {
        plusOneSlots: 0,
      }).expect(200);

      const map = await getMap(ana.cookie, weddingId);
      expect(map.guests.map(({ guestId }) => guestId)).not.toContain(slot.id);
      expect(map.tables[0]?.occupied).toBe(1);
      expect(map.totals.seated).toBe(1);
      expect(map.attention).toEqual([]);
    });

    it('RN06 - diminuir os lugares abaixo dos ocupados grava e só avisa', async () => {
      const { weddingId, ana, luiz, celia } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await assign(ana.cookie, weddingId, [luiz.id, celia.id], four.id).expect(200);

      await editTable(ana.cookie, weddingId, four.id, { seats: 1, version: four.version }).expect(
        200,
      );

      const map = await getMap(ana.cookie, weddingId);
      expect(map.tables[0]).toMatchObject({ seats: 1, occupied: 2 });
      expect(map.totals).toMatchObject({ seated: 2, freeSeats: 0 });
    });

    it('RN07 - o recusado e o da lixeira aparecem com o motivo e não contam nos lugares', async () => {
      const { weddingId, ana, luiz, celia, gabriel } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await assign(ana.cookie, weddingId, [luiz.id, celia.id, gabriel.id], four.id).expect(200);

      await decline(celia.id);
      await trashGuest(ana.cookie, weddingId, gabriel.id);

      const map = await getMap(ana.cookie, weddingId);
      expect(
        map.attention.map(({ name, reason, tableId }) => [name, reason, tableId]).sort(),
      ).toEqual([
        ['Célia', 'declined', four.id],
        ['Gabriel', 'trashed', four.id],
      ]);
      expect(map.guests.map(({ guestId }) => guestId)).not.toContain(celia.id);
      expect(map.guests.map(({ guestId }) => guestId)).not.toContain(gabriel.id);
      expect(map.tables[0]?.occupied).toBe(1);
      expect(map.totals.seated).toBe(1);
    });

    it('RN07 - quem volta da lixeira volta na mesa, com o aviso, até o "Ok"', async () => {
      const { weddingId, ana, gabriel } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await seat(ana.cookie, weddingId, gabriel.id, four.id).expect(200);
      await trashGuest(ana.cookie, weddingId, gabriel.id);

      await restore(ana.cookie, weddingId, 'guest', gabriel.id);

      const map = await getMap(ana.cookie, weddingId);
      expect(map.attention).toEqual([
        expect.objectContaining({ guestId: gabriel.id, reason: 'restored', tableId: four.id }),
      ]);
      expect(map.tables[0]?.occupied).toBe(1);
      await acknowledge(ana.cookie, weddingId, gabriel.id).expect(204);
      expect((await getMap(ana.cookie, weddingId)).attention).toEqual([]);
      expect((await row(gabriel.id)).seatingTableId).toBe(four.id);
    });

    it('RN07 - o grupo restaurado leva o aviso em cada pessoa sentada, e sentar de novo o tira', async () => {
      const { weddingId, ana, moreira, luiz, celia } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await assign(ana.cookie, weddingId, [luiz.id, celia.id], four.id).expect(200);
      await send('delete', `${base(weddingId)}/parties/${moreira.id}`, ana.cookie).expect(200);
      expect((await getMap(ana.cookie, weddingId)).attention.map(({ reason }) => reason)).toEqual([
        'trashed',
        'trashed',
      ]);

      await restore(ana.cookie, weddingId, 'party', moreira.id);
      expect((await getMap(ana.cookie, weddingId)).attention.map(({ reason }) => reason)).toEqual([
        'restored',
        'restored',
      ]);

      await seat(ana.cookie, weddingId, luiz.id, four.id).expect(200);
      expect((await getMap(ana.cookie, weddingId)).attention.map(({ guestId }) => guestId)).toEqual(
        [celia.id],
      );
    });

    it('RN07 - restaurado depois de a mesa sair, volta sem mesa e sem aviso', async () => {
      const { weddingId, ana, gabriel } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await seat(ana.cookie, weddingId, gabriel.id, four.id).expect(200);
      await trashGuest(ana.cookie, weddingId, gabriel.id);
      await removeTable(ana.cookie, weddingId, four.id).expect(204);

      await restore(ana.cookie, weddingId, 'guest', gabriel.id);

      const map = await getMap(ana.cookie, weddingId);
      expect(map.attention).toEqual([]);
      expect(map.guests.find(({ guestId }) => guestId === gabriel.id)?.tableId).toBeNull();
    });

    it('RN07 - o "Ok" não vale para quem está na lixeira nem para quem não existe', async () => {
      const { weddingId, ana, gabriel } = await seeded();
      await trashGuest(ana.cookie, weddingId, gabriel.id);

      for (const id of [gabriel.id, randomUUID()])
        expect((await acknowledge(ana.cookie, weddingId, id).expect(404)).body.error).toBe(
          'GUEST_NOT_FOUND',
        );
    });
  });

  describe('As chaves do site (RN09)', () => {
    it('RN09 - liga uma de cada vez e põe no log só o que mudou', async () => {
      const { weddingId, ana, juliana } = await wedding();

      const first = await settings(juliana.cookie, weddingId, { showTableOnSite: true }).expect(
        200,
      );
      expect(first.body).toEqual({ showTableOnSite: true, showQrOnSite: false });
      await settings(ana.cookie, weddingId, { showTableOnSite: true }).expect(200);
      await settings(ana.cookie, weddingId, {}).expect(200);
      const last = await settings(ana.cookie, weddingId, { showQrOnSite: true }).expect(200);

      expect(last.body).toEqual({ showTableOnSite: true, showQrOnSite: true });
      expect((await getMap(ana.cookie, weddingId)).settings).toEqual(last.body);
      expect((await logs(weddingId, 'event_day.')).map(({ data }) => data)).toEqual([
        { showTableOnSite: true },
        { showQrOnSite: true },
      ]);
    });

    it.each([[{ showTableOnSite: null }], [{ showQrOnSite: null }], [{ showQrOnSite: 'sim' }]])(
      'RN09 - recusa %j com 400',
      async (body) => {
        const { weddingId, ana } = await wedding();
        await settings(ana.cookie, weddingId, body).expect(400);
      },
    );
  });

  describe('Quem e os estados do casamento (RN01, RN02)', () => {
    /** Todas as escritas do mapa, para um casamento com uma mesa e uma pessoa. */
    const writes = (cookie: string, weddingId: string, tableId: string, guestId: string) => [
      () => createTable(cookie, weddingId, { name: 'Nova', seats: 8 }),
      () => editTable(cookie, weddingId, tableId, { seats: 2, version: 1 }),
      () => removeTable(cookie, weddingId, tableId),
      () => seat(cookie, weddingId, guestId, tableId),
      () => assign(cookie, weddingId, [guestId], tableId),
      () => acknowledge(cookie, weddingId, guestId),
      () => settings(cookie, weddingId, { showTableOnSite: true }),
    ];

    it('RN01 - sem vínculo, o casamento não existe', async () => {
      const { weddingId, ana, luiz } = await seeded();
      const four = await table(ana.cookie, weddingId);
      const stranger = await signedInUser({ app });

      await http()
        .get(`${base(weddingId)}/seating`)
        .set('Cookie', stranger.cookie)
        .expect(404);
      for (const call of writes(stranger.cookie, weddingId, four.id, luiz.id))
        expect((await call().expect(404)).body.error).toBe('WEDDING_NOT_FOUND');
    });

    it('RN01 - o vendedor colaborador não vê nem muda o mapa', async () => {
      const seller = await seedReferrer({ db, kind: 'seller', name: 'Vendas' });
      const { weddingId } = await seedReferrerWedding({
        db,
        referrerUserId: seller.userId,
        referrerKind: 'seller',
      });
      const cookie = await openSession({ app, userId: seller.userId });

      const read = await http()
        .get(`${base(weddingId)}/seating`)
        .set('Cookie', cookie)
        .expect(403);

      expect(read.body.error).toBe('ACTION_NOT_ALLOWED');
      for (const call of writes(cookie, weddingId, uuidV7(), uuidV7()))
        expect((await call().expect(403)).body.error).toBe('ACTION_NOT_ALLOWED');
    });

    it('RN01 - a cerimonialista colaboradora usa o mapa inteiro', async () => {
      const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const { weddingId } = await seedReferrerWedding({ db, referrerUserId: planner.userId });
      const cookie = await openSession({ app, userId: planner.userId });

      await table(cookie, weddingId);

      expect((await getMap(cookie, weddingId)).tables).toHaveLength(1);
    });

    it.each([
      ['bloqueado', { blockedAt: new Date() }, 403, 'WEDDING_BLOCKED'],
      [
        'com a exclusão agendada',
        { deletionScheduledFor: new Date(Date.now() + 5 * DAY) },
        409,
        'WEDDING_DELETION_SCHEDULED',
      ],
    ])(
      'RN02 - %s: o mapa abre em leitura e as escritas recusam',
      async (_, data, status, error) => {
        const { weddingId, ana, luiz } = await seeded();
        const four = await table(ana.cookie, weddingId);
        await db.wedding.update({ where: { id: weddingId }, data });

        expect((await getMap(ana.cookie, weddingId)).tables).toHaveLength(1);
        for (const call of writes(ana.cookie, weddingId, four.id, luiz.id))
          expect((await call().expect(status)).body.error).toBe(error);
      },
    );

    it('RN02 - no Ver como o casal, o mapa abre e nada é escrito', async () => {
      const { weddingId, ana, luiz, celia } = await seeded();
      const four = await table(ana.cookie, weddingId);
      await seat(ana.cookie, weddingId, luiz.id, four.id).expect(200);
      await decline(celia.id);
      for (const role of ['admin', 'support'] as const) {
        const staff = await staffUser({ app, role });
        await send('post', `/v1/admin/weddings/${weddingId}/support-sessions`, staff.cookie, {
          reason: 'Casal pediu ajuda com as mesas.',
        }).expect(201);

        const map = await getMap(staff.cookie, weddingId);

        expect(map.tables).toEqual([expect.objectContaining({ id: four.id, occupied: 1 })]);
        for (const call of writes(staff.cookie, weddingId, four.id, luiz.id))
          expect((await call().expect(403)).body.error).toBe('SUPPORT_READ_ONLY');
      }
    });

    it('RN02 - sem data de casamento, o mapa funciona', async () => {
      const { weddingId, ana, luiz } = await seeded();
      await db.wedding.update({ where: { id: weddingId }, data: { eventDate: null } });
      const four = await table(ana.cookie, weddingId);

      await seat(ana.cookie, weddingId, luiz.id, four.id).expect(200);
    });
  });
});
