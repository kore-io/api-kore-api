import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';
import { textWithoutIds } from '../support/harness/text-without-ids';

const APP_ORIGIN = 'http://localhost:5173';
const MINUTE = 60_000;
const BASE = new Date('2026-09-27T22:00:00Z');
const at = (minutes: number) => new Date(BASE.getTime() + minutes * MINUTE);
/** O que a colaboradora e o suporte recebem de cada aviso, e nada mais (RN08). */
const BASIC_KEYS = ['createdAt', 'giftId', 'giftTitle', 'id', 'partyName'];

type Row = Record<string, unknown> & { id: string };

/**
 * Presentes › Informados, do lado do casal (Presentes informados RN06 a RN09,
 * RN13 e RN15; decisões 375, D9, D15 e D17, 379(c) e 385).
 */
describe('Presentes informados: o casal (banco real)', () => {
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

  async function scenario() {
    const ana = await signedInUser({ app, name: 'Ana' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    const slug = `ana-e-marcos-${randomUUID().slice(0, 8)}`;
    await db.wedding.update({ where: { id: weddingId }, data: { slug } });
    const gift = (title: string, position: number, data: object = {}) =>
      db.gift.create({
        data: { weddingId, kind: 'item', title, amountCents: 45_000, position, ...data },
      });
    const pots = await gift('Jogo de panelas', 1);
    const coffee = await gift('Cafeteira', 2, { closedAt: BASE });
    const party = async (name: string, guest: string) => {
      const { id } = await db.party.create({
        data: { weddingId, name, linkToken: randomBytes(16).toString('base64url') },
      });
      const { id: guestId } = await db.guest.create({
        data: { weddingId, partyId: id, name: guest },
      });
      return { partyId: id, signedByGuestId: guestId };
    };
    const rocha = await party('Família Rocha', 'Bruno Lima');
    const silva = await party('Família Silva', 'Joana Silva');
    const declare = async (minutes: number, data: Record<string, unknown> = {}) =>
      (
        await db.declaredGift.create({
          data: {
            id: uuidV7(),
            createdAt: at(minutes),
            weddingId,
            giftId: pots.id,
            giftTitle: 'Jogo de panelas',
            ...rocha,
            amountCents: 50_000,
            idempotencyKey: randomUUID(),
            requestHash: 'x',
            ...data,
          },
        })
      ).id;
    return { ana, juliana, weddingId, slug, pots, coffee, rocha, silva, declare };
  }

  const base = (weddingId: string) => `/v1/weddings/${weddingId}/declared-gifts`;
  const list = (weddingId: string, cookie: string, query: object = {}) =>
    http().get(base(weddingId)).query(query).set('Cookie', cookie);
  const rows = async (weddingId: string, cookie: string, query: object = {}) =>
    (await list(weddingId, cookie, query).expect(200)).body.data as Row[];
  const ids = async (weddingId: string, cookie: string, query: object = {}) =>
    (await rows(weddingId, cookie, query)).map((row) => row.id);
  const act = (weddingId: string, cookie: string, id: string, action: 'hide' | 'unhide') =>
    http()
      .post(`${base(weddingId)}/${id}/${action}`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN);
  const download = (weddingId: string, cookie: string) =>
    http()
      .get(`${base(weddingId)}/export`)
      .set('Cookie', cookie)
      .buffer()
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done(null, Buffer.concat(chunks)));
      });

  it('RN06 - a pessoa dona vê os ativos, do mais novo para o mais antigo, com valor, mensagem e quem assinou, sem total', async () => {
    const { ana, weddingId, pots, coffee, silva, declare } = await scenario();
    const first = await declare(0, { message: 'Aproveitem muito!' });
    const second = await declare(5, {
      ...silva,
      giftId: coffee.id,
      giftTitle: 'Cafeteira',
      amountCents: 38_050,
    });
    await declare(10, { withdrawnAt: at(11) });
    await declare(12, { hiddenAt: at(13), hiddenByUserId: ana.userId });

    const response = await list(weddingId, ana.cookie).expect(200);

    expect(response.body).toEqual({
      data: [
        {
          id: second,
          giftId: coffee.id,
          giftTitle: 'Cafeteira',
          partyName: 'Família Silva',
          createdAt: at(5).toISOString(),
          signerName: 'Joana Silva',
          amountCents: 38_050,
          message: null,
        },
        {
          id: first,
          giftId: pots.id,
          giftTitle: 'Jogo de panelas',
          partyName: 'Família Rocha',
          createdAt: at(0).toISOString(),
          signerName: 'Bruno Lima',
          amountCents: 50_000,
          message: 'Aproveitem muito!',
        },
      ],
      nextCursor: null,
      giftOptions: [
        { giftId: coffee.id, title: 'Cafeteira' },
        { giftId: pots.id, title: 'Jogo de panelas' },
      ],
    });
    expect(await ids(weddingId, ana.cookie, { giftId: coffee.id })).toEqual([second]);
  });

  it('RN06 e RN13 - o grupo na lixeira fica intacto; o grupo, o convidado e o presente expurgados deixam o aviso', async () => {
    const { ana, weddingId, pots, coffee, rocha, silva, declare } = await scenario();
    const kept = await declare(0);
    const gone = await declare(1, {
      ...silva,
      signedByGuestId: null,
      partyId: null,
      giftId: coffee.id,
      giftTitle: 'Cafeteira',
    });
    await db.party.update({ where: { id: rocha.partyId }, data: { deletedAt: BASE } });
    await db.gift.delete({ where: { id: coffee.id } });

    const response = await list(weddingId, ana.cookie).expect(200);

    expect(response.body.data).toEqual([
      expect.objectContaining({
        id: gone,
        giftId: null,
        giftTitle: 'Cafeteira',
        partyName: null,
        signerName: null,
      }),
      expect.objectContaining({ id: kept, partyName: 'Família Rocha', signerName: 'Bruno Lima' }),
    ]);
    // O presente apagado não entra no filtro: só em "Todos os presentes".
    expect(response.body.giftOptions).toEqual([{ giftId: pots.id, title: 'Jogo de panelas' }]);
  });

  it('RN06 - 50 por vez, pelo cursor, sem perder os da mesma hora; cursor de outra coisa é 400', async () => {
    const { ana, weddingId, declare } = await scenario();
    const all: string[] = [];
    for (let n = 0; n < 53; n++) all.push(await declare(n < 4 ? 0 : n));

    const first = await list(weddingId, ana.cookie).expect(200);
    const second = await list(weddingId, ana.cookie, {
      cursor: first.body.nextCursor as string,
    }).expect(200);

    expect(first.body.data).toHaveLength(50);
    expect(second.body.nextCursor).toBeNull();
    const seen = [...first.body.data, ...second.body.data].map((row: Row) => row.id);
    expect(seen).toHaveLength(53);
    expect(new Set(seen)).toEqual(new Set(all));
    const refused = await list(weddingId, ana.cookie, { cursor: 'abc' }).expect(400);
    expect(refused.body.errors).toEqual([expect.objectContaining({ path: 'cursor' })]);
  });

  it('RN08 - a colaboradora vê o grupo, o presente e a data, e mais nada; sem ocultos, sem exportar e sem ocultar', async () => {
    const { juliana, weddingId, coffee, declare } = await scenario();
    const shown = await declare(0, { message: 'Com carinho, Bruno' });
    const hidden = await declare(1, {
      giftId: coffee.id,
      giftTitle: 'Cafeteira',
      hiddenAt: at(2),
    });

    const response = await list(weddingId, juliana.cookie).expect(200);

    expect(response.body.data).toHaveLength(1);
    expect(Object.keys(response.body.data[0] as Row).sort()).toEqual(BASIC_KEYS);
    for (const secret of ['50000', 'carinho', 'Bruno'])
      expect(textWithoutIds(response.body)).not.toContain(secret);
    // As opções saem dos avisos da visão: o oculto não aparece.
    expect(response.body.giftOptions).toEqual([
      expect.objectContaining({ title: 'Jogo de panelas' }),
    ]);
    for (const refused of [
      await list(weddingId, juliana.cookie, { hidden: 'true' }).expect(403),
      await download(weddingId, juliana.cookie).expect(403),
      await act(weddingId, juliana.cookie, shown, 'hide').expect(403),
      await act(weddingId, juliana.cookie, hidden, 'unhide').expect(403),
    ])
      expect(refused.status).toBe(403);
    expect((await db.declaredGift.findUniqueOrThrow({ where: { id: shown } })).hiddenAt).toBeNull();
    const stranger = await signedInUser({ app });
    await list(weddingId, stranger.cookie).expect(404);
  });

  it('RN07 - ocultar tira da lista e põe em Ocultos, sem apagar; reexibir devolve; o log registra uma vez cada', async () => {
    const { ana, weddingId, coffee, declare } = await scenario();
    const other = await declare(0);
    const target = await declare(1, { giftId: coffee.id, giftTitle: 'Cafeteira' });

    await act(weddingId, ana.cookie, target, 'hide').expect(204);
    await act(weddingId, ana.cookie, target, 'hide').expect(204);

    expect(await ids(weddingId, ana.cookie)).toEqual([other]);
    const hidden = await list(weddingId, ana.cookie, { hidden: 'true' }).expect(200);
    expect((hidden.body.data as Row[]).map((row) => row.id)).toEqual([target]);
    expect(hidden.body.giftOptions).toEqual([{ giftId: coffee.id, title: 'Cafeteira' }]);
    expect(await db.declaredGift.findUniqueOrThrow({ where: { id: target } })).toMatchObject({
      hiddenByUserId: ana.userId,
      withdrawnAt: null,
    });

    await act(weddingId, ana.cookie, target, 'unhide').expect(204);
    await act(weddingId, ana.cookie, target, 'unhide').expect(204);

    expect(await ids(weddingId, ana.cookie)).toEqual([target, other]);
    expect(await db.declaredGift.findUniqueOrThrow({ where: { id: target } })).toMatchObject({
      hiddenAt: null,
      hiddenByUserId: null,
    });
    const log = await db.applicationLog.findMany({
      where: { weddingId, entityId: target },
      orderBy: { createdAt: 'asc' },
    });
    expect(log.map((line) => [line.action, line.actorUserId, line.data])).toEqual([
      ['gift_declaration.hidden', ana.userId, null],
      ['gift_declaration.unhidden', ana.userId, null],
    ]);
  });

  it('RN07 - dois pedidos de ocultar ao mesmo tempo: os dois respondem 204, com uma mudança e um registro no log', async () => {
    const { ana, weddingId, declare } = await scenario();
    const target = await declare(0);
    // Outra conexão segura a linha até os dois pedidos já terem lido o estado.
    const holder = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM declared_gifts WHERE id = $1 FOR UPDATE', [target]);
      const both = Promise.all([
        act(weddingId, ana.cookie, target, 'hide').then((response) => response.status),
        act(weddingId, ana.cookie, target, 'hide').then((response) => response.status),
      ]);
      for (let attempt = 0; ; attempt++) {
        // Dentro da transação, a vista das conexões fica parada sem isto.
        await holder.query('SELECT pg_stat_clear_snapshot()');
        const { rows } = await holder.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE wait_event_type = 'Lock' AND datname = current_database()
             AND query LIKE '%UPDATE declared_gifts%'`,
        );
        if (rows[0].waiting >= 2) break;
        if (attempt > 150) throw new Error('Os dois pedidos não chegaram à gravação.');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await holder.query('COMMIT');

      expect(await both).toEqual([204, 204]);
    } finally {
      await holder.end();
    }
    expect(
      await db.applicationLog.count({
        where: { weddingId, entityId: target, action: 'gift_declaration.hidden' },
      }),
    ).toBe(1);
  });

  it('RN07 e RN15 - desfeito, de outro casamento ou id que não é UUID é 404; bloqueado e exclusão agendada recusam, e a lista e a exportação seguem', async () => {
    const { ana, weddingId, declare } = await scenario();
    const other = await scenario();
    const theirs = await other.declare(0);
    const withdrawn = await declare(0, { withdrawnAt: at(1) });
    const active = await declare(2);

    for (const id of [withdrawn, theirs, randomUUID(), 'abc']) {
      const refused = await act(weddingId, ana.cookie, id, 'hide').expect(404);
      expect(refused.body.error).toBe('DECLARATION_NOT_FOUND');
    }
    await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
    const blocked = await act(weddingId, ana.cookie, active, 'hide').expect(403);
    expect(blocked.body.error).toBe('WEDDING_BLOCKED');
    expect(await ids(weddingId, ana.cookie)).toEqual([active]);
    await download(weddingId, ana.cookie).expect(200);
    await db.wedding.update({
      where: { id: weddingId },
      data: { blockedAt: null, deletionScheduledFor: new Date(Date.now() + 7 * 86_400_000) },
    });
    const scheduled = await act(weddingId, ana.cookie, active, 'hide').expect(409);
    expect(scheduled.body.error).toBe('WEDDING_DELETION_SCHEDULED');
    await download(weddingId, ana.cookie).expect(200);
    expect(
      (await db.declaredGift.findUniqueOrThrow({ where: { id: active } })).hiddenAt,
    ).toBeNull();
  });

  it('RN09 e RN13 - a planilha leva os ativos, também de presente encerrado, tudo como texto; sem os desfeitos e os ocultos', async () => {
    const { ana, weddingId, slug, coffee, silva, declare } = await scenario();
    await declare(0, { message: '=1+1', amountCents: 150_050 });
    await declare(1, {
      ...silva,
      signedByGuestId: null,
      giftId: coffee.id,
      giftTitle: 'Cafeteira',
      amountCents: 38_000,
    });
    await declare(2, { partyId: null, signedByGuestId: null });
    await declare(3, { withdrawnAt: at(4), message: 'desfeito' });
    await declare(5, { hiddenAt: at(6), message: 'oculto' });

    const response = await download(weddingId, ana.cookie).expect(200);

    expect(response.headers['content-disposition']).toContain(`presentes-${slug}.xlsx`);
    expect(response.headers['cache-control']).toBe('no-store');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(response.body);
    const sheet = workbook.worksheets[0];
    const cells: unknown[][] = [];
    sheet.eachRow((row) => {
      const values: unknown[] = [];
      for (let column = 1; column <= 6; column++) values.push(row.getCell(column).value ?? '');
      cells.push(values);
    });
    expect(cells).toEqual([
      ['Grupo', 'Quem assinou', 'Presente', 'Valor informado', 'Mensagem', 'Data'],
      ['Grupo removido', 'Pessoa removida', 'Jogo de panelas', 'R$ 500', '', '27/09 às 19h02'],
      ['Família Silva', 'Pessoa removida', 'Cafeteira', 'R$ 380', '', '27/09 às 19h01'],
      ['Família Rocha', 'Bruno Lima', 'Jogo de panelas', 'R$ 1.500,50', '=1+1', '27/09 às 19h'],
    ]);
    const formula = sheet.getRow(4).getCell(5);
    expect(formula.type).toBe(ExcelJS.ValueType.String);
    expect(formula.formula).toBeUndefined();
  });

  it('RN09 - só com ocultos e desfeitos, não há o que exportar', async () => {
    const { ana, weddingId, declare } = await scenario();
    await declare(0, { hiddenAt: at(1) });
    await declare(2, { withdrawnAt: at(3) });

    const refused = await list(weddingId, ana.cookie).expect(200);
    expect(refused.body.data).toEqual([]);
    const empty = await http()
      .get(`${base(weddingId)}/export`)
      .set('Cookie', ana.cookie)
      .expect(409);

    expect(empty.body.error).toBe('NOTHING_TO_EXPORT');
  });

  it('RN08 (decisões 379(c) e 385) - no Ver como o casal, o suporte vê como a colaboradora, e o Admin, como o casal, só em leitura', async () => {
    const { weddingId, declare } = await scenario();
    const shown = await declare(0, { message: 'Com carinho, Bruno' });
    const hidden = await declare(1, { hiddenAt: at(2), message: 'Oculto' });
    const view = async (role: 'admin' | 'support') => {
      const staff = await staffUser({ app, role });
      await http()
        .post(`/v1/admin/weddings/${weddingId}/support-sessions`)
        .set('Cookie', staff.cookie)
        .set('Origin', APP_ORIGIN)
        .send({ reason: 'Casal não acha os presentes.' })
        .expect(201);
      return staff.cookie;
    };

    const support = await view('support');
    const basic = await list(weddingId, support).expect(200);
    expect((basic.body.data as Row[]).map((row) => Object.keys(row).sort())).toEqual([BASIC_KEYS]);
    for (const secret of ['50000', 'carinho', 'Bruno', 'Oculto'])
      expect(textWithoutIds(basic.body)).not.toContain(secret);
    await list(weddingId, support, { hidden: 'true' }).expect(403);

    const admin = await view('admin');
    expect(await rows(weddingId, admin)).toEqual([
      expect.objectContaining({
        id: shown,
        amountCents: 50_000,
        message: 'Com carinho, Bruno',
        signerName: 'Bruno Lima',
      }),
    ]);
    expect(await rows(weddingId, admin, { hidden: 'true' })).toEqual([
      expect.objectContaining({ id: hidden, message: 'Oculto' }),
    ]);
    for (const cookie of [support, admin]) {
      const write = await act(weddingId, cookie, shown, 'hide').expect(403);
      expect(write.body.error).toBe('SUPPORT_READ_ONLY');
      const file = await http()
        .get(`${base(weddingId)}/export`)
        .set('Cookie', cookie)
        .expect(403);
      expect(file.body.error).toBe('SUPPORT_READ_ONLY');
    }
  });
});
