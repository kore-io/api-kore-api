import { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import jsQR from 'jsqr';
import sharp from 'sharp';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { PrismaService } from '@/shared/database/prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { SITE_CLOCK } from '@/modules/site/application/ports/site-clock.port';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const SITE_ORIGIN = 'http://localhost:5174';
const APP_ORIGIN = 'http://localhost:5173';
const DAY_MS = 86_400_000;

// O casamento é no futuro (a rotina de pós-evento de outra suíte não o alcança);
// a janela é a do relógio injetado, nunca a do relógio real.
const EVENT_DATE = localDate({
  at: new Date(Date.now() + 60 * DAY_MS),
  timezone: 'America/Sao_Paulo',
});
/** Um instante em São Paulo (UTC-3), a tantos dias do casamento. */
const at = (offset: number, time: string) => {
  const date = new Date(Date.parse(`${EVENT_DATE}T00:00:00Z`) + offset * DAY_MS);
  return new Date(`${date.toISOString().slice(0, 10)}T${time}:00-03:00`);
};

type Rsvp = 'confirmed' | 'pending' | 'declined';

/** Mesa e QR do grupo no site (banco real). */
describe('Mesa e QR do grupo no site (banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let clock = at(0, '12:00');

  beforeAll(async () => {
    app = await createTestApp({
      override: (builder) => builder.overrideProvider(SITE_CLOCK).useValue({ now: () => clock }),
    });
    db = app.get(BackofficePrismaService);
  });

  beforeEach(() => {
    clock = at(0, '12:00');
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const ip = () => `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 250)).join('.')}`;
  const exchange = (slug: string, token: string) =>
    http()
      .post(`/v1/sites/${slug}/party-session`)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', ip())
      .send({ token });
  const site = (slug: string, cookie?: string) => {
    const call = http()
      .get(`/v1/sites/${slug}`)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', ip());
    return cookie ? call.set('Cookie', cookie) : call;
  };
  const cookieOf = (response: request.Response) =>
    ([] as string[]).concat(response.headers['set-cookie'] ?? [])[0].split(';')[0];
  const token = () => randomBytes(16).toString('base64url');

  async function table(weddingId: string, name: string) {
    return db.seatingTable.create({ data: { weddingId, name, seats: 10 } });
  }

  async function guest(
    party: { id: string; weddingId: string },
    name: string | null,
    {
      rsvp = 'confirmed',
      tableId = null,
      order,
    }: { rsvp?: Rsvp; tableId?: string | null; order: number },
  ) {
    return db.guest.create({
      data: {
        weddingId: party.weddingId,
        partyId: party.id,
        name,
        isPlusOne: name === null,
        rsvpStatus: rsvp,
        respondedAt: rsvp === 'pending' ? null : new Date(),
        seatingTableId: tableId,
        joinedPartyAt: new Date(Date.UTC(2026, 0, 1, 0, 0, order)),
      },
    });
  }

  /** Luiz, Célia e Pedro confirmados na Mesa 7; outro grupo na mesma mesa. */
  async function wedding({
    showTable = true,
    showQr = true,
  }: { showTable?: boolean; showQr?: boolean } = {}) {
    const ana = await signedInUser({ app, name: 'Ana' });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    const slug = `ana-e-marcos-${randomUUID().slice(0, 8)}`;
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        slug,
        status: 'published',
        publishedAt: new Date(),
        eventDate: new Date(`${EVENT_DATE}T00:00:00Z`),
        timezone: 'America/Sao_Paulo',
        showTableOnSite: showTable,
        showQrOnSite: showQr,
      },
    });
    const moreira = await db.party.create({
      data: { weddingId, name: 'Família Moreira', linkToken: token() },
    });
    const duarte = await db.party.create({
      data: { weddingId, name: 'Família Duarte', linkToken: token() },
    });
    const seven = await table(weddingId, 'Mesa 7');
    const luiz = await guest(moreira, 'Luiz', { tableId: seven.id, order: 1 });
    const celia = await guest(moreira, 'Célia', { tableId: seven.id, order: 2 });
    const pedro = await guest(moreira, 'Pedro', { tableId: seven.id, order: 3 });
    await guest(duarte, 'Rafaela Duarte', { tableId: seven.id, order: 1 });
    const change = (data: Parameters<typeof db.wedding.update>[0]['data']) =>
      db.wedding.update({ where: { id: weddingId }, data });
    const seat = (id: string, data: { seatingTableId?: string | null; rsvpStatus?: Rsvp }) =>
      db.guest.update({ where: { id }, data });
    return { ana, weddingId, slug, moreira, duarte, seven, luiz, celia, pedro, change, seat };
  }

  /** O grupo identificado lendo o site, no instante do relógio. */
  async function asParty({ slug, moreira }: { slug: string; moreira: { linkToken: string } }) {
    const cookie = cookieOf(await exchange(slug, moreira.linkToken).expect(200));
    return site(slug, cookie).expect(200);
  }

  async function asPreview(
    { ana, weddingId, slug }: { ana: { cookie: string }; weddingId: string; slug: string },
    body: object,
  ) {
    const { url } = (
      await http()
        .post(`/v1/weddings/${weddingId}/site-previews`)
        .set('Cookie', ana.cookie)
        .set('Origin', APP_ORIGIN)
        .send(body)
        .expect(201)
    ).body as { url: string };
    const session = await http()
      .post(`/v1/sites/${slug}/preview-session`)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', ip())
      .send({ token: new URL(url).searchParams.get('previa') })
      .expect(200);
    return site(slug, cookieOf(session)).expect(200);
  }

  async function read(svg: string) {
    const { data, info } = await sharp(Buffer.from(svg), { density: 600 })
      .resize(600, 600, { kernel: 'nearest' })
      .flatten({ background: '#ffffff' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data;
  }

  it('RN01 - chaves desligadas: o grupo não recebe mesa nem QR', async () => {
    const scene = await wedding({ showTable: false, showQr: false });

    const { body } = await asParty(scene);

    expect(body.viewer.party).toEqual({
      name: 'Família Moreira',
      table: null,
      entryQr: null,
      entryQrPreview: false,
      tableHiddenReason: null,
    });
    expect(JSON.stringify(body)).not.toContain('Mesa 7');
    expect(JSON.stringify(body)).not.toContain('<svg');
  });

  it('RN01 - as duas chaves são independentes', async () => {
    const onlyTable = await asParty(await wedding({ showQr: false }));
    expect(onlyTable.body.viewer.party).toMatchObject({
      table: { together: 'Mesa 7' },
      entryQr: null,
    });

    const onlyQr = await asParty(await wedding({ showTable: false }));
    expect(onlyQr.body.viewer.party.table).toBeNull();
    expect(onlyQr.body.viewer.party.entryQr.svg).toContain('<svg');
    expect(JSON.stringify(onlyQr.body)).not.toContain('Mesa 7');
  });

  it('RN02 e RN03 - grupo junto: uma linha, sem nomes do outro grupo da mesma mesa, sem cache', async () => {
    const scene = await wedding();

    const response = await asParty(scene);

    expect(response.body.viewer.party.table).toEqual({ together: 'Mesa 7' });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(JSON.stringify(response.body)).not.toContain('Rafaela');
    expect(JSON.stringify(response.body)).not.toContain('Duarte');
    expect(JSON.stringify(response.body)).not.toContain(scene.moreira.linkToken);
  });

  it('RN03 - grupo dividido: cada nome com a sua mesa, o nome da mesa como texto', async () => {
    const scene = await wedding();
    const kids = await table(scene.weddingId, '<b>Crianças</b>');
    await scene.seat(scene.pedro.id, { seatingTableId: kids.id });

    const { body } = await asParty(scene);

    expect(body.viewer.party.table).toEqual({
      guests: [
        { name: 'Luiz', table: 'Mesa 7' },
        { name: 'Célia', table: 'Mesa 7' },
        { name: 'Pedro', table: '<b>Crianças</b>' },
      ],
    });
  });

  it('RN03 - só quem marcou Vou: pendente, recusado, vaga sem nome e lixeira não aparecem', async () => {
    const scene = await wedding();
    // Em outra mesa: se entrassem na conta, o grupo não sairia junto.
    const other = await table(scene.weddingId, 'Crianças');
    await scene.seat(scene.celia.id, { rsvpStatus: 'pending', seatingTableId: other.id });
    await scene.seat(scene.pedro.id, { rsvpStatus: 'declined', seatingTableId: other.id });
    await guest(scene.moreira, null, { rsvp: 'pending', tableId: other.id, order: 4 });
    const trashed = await guest(scene.moreira, 'Marta', { order: 5 });
    await db.guest.update({ where: { id: trashed.id }, data: { deletedAt: new Date() } });

    const { body } = await asParty(scene);

    // Luiz é o único com Vou: o grupo dele de mesa para mostrar está junto.
    expect(body.viewer.party.table).toEqual({ together: 'Mesa 7' });
    expect(JSON.stringify(body)).not.toContain('Marta');
  });

  it('RN03 e decisão 407(4) - a vaga sem nome não entra, mesmo confirmada e sentada: no site e na prévia', async () => {
    const scene = await wedding();
    const other = await table(scene.weddingId, 'Crianças');
    await guest(scene.moreira, null, { rsvp: 'confirmed', tableId: other.id, order: 4 });

    const identified = await asParty(scene);
    const preview = await asPreview(scene, { mode: 'party', partyId: scene.moreira.id });

    expect(identified.body.viewer.party.table).toEqual({ together: 'Mesa 7' });
    expect(preview.body.viewer.party.table).toEqual({ together: 'Mesa 7', hidden: false });
  });

  it('RN03 - quem marcou Vou sem mesa desfaz o "junto"; mesa removida conta como sem mesa', async () => {
    const scene = await wedding();
    const removed = await table(scene.weddingId, 'Padrinhos');
    await scene.seat(scene.pedro.id, { seatingTableId: removed.id });
    await db.seatingTable.update({ where: { id: removed.id }, data: { deletedAt: new Date() } });

    const { body } = await asParty(scene);

    expect(body.viewer.party.table).toEqual({
      guests: [
        { name: 'Luiz', table: 'Mesa 7' },
        { name: 'Célia', table: 'Mesa 7' },
      ],
    });
    expect(JSON.stringify(body)).not.toContain('Padrinhos');
  });

  it('RN03 - ninguém do grupo sentado: sem cartão da mesa', async () => {
    const scene = await wedding();
    await db.guest.updateMany({
      where: { partyId: scene.moreira.id },
      data: { seatingTableId: null },
    });

    expect((await asParty(scene)).body.viewer.party.table).toBeNull();
  });

  it('RN02 - o visitante não recebe mesa nem QR', async () => {
    const scene = await wedding();

    const { body } = await site(scene.slug).expect(200);

    expect(body.viewer).toEqual({ kind: 'visitor', party: null, preview: null });
    expect(JSON.stringify(body)).not.toContain('Mesa 7');
    expect(JSON.stringify(body)).not.toContain('<svg');
  });

  it.each([
    [-2, '23:59', true, false],
    [-1, '00:00', true, true],
    [1, '11:59', true, true],
    [1, '12:00', false, false],
  ])('RN04 e RN05 - no dia %i às %s: mesa %s, QR %s', async (offset, time, hasTable, hasQr) => {
    const scene = await wedding();
    clock = at(offset, time);

    const { party } = (await asParty(scene)).body.viewer;

    expect(party.table !== null).toBe(hasTable);
    expect(party.entryQr !== null).toBe(hasQr);
  });

  it('RN06 - o QR lê o link do grupo, em preto sobre branco; o link regenerado muda o QR', async () => {
    const scene = await wedding();

    const { svg } = (await asParty(scene)).body.viewer.party.entryQr as { svg: string };

    expect(await read(svg)).toBe(`${SITE_ORIGIN}/${scene.slug}/grupo/${scene.moreira.linkToken}`);
    expect(svg).toContain('#ffffff');
    expect(svg).toContain('#000000');

    const linkToken = token();
    await db.party.update({
      where: { id: scene.moreira.id },
      data: { linkToken, linkVersion: { increment: 1 } },
    });
    const next = await asParty({ slug: scene.slug, moreira: { linkToken } });
    expect(await read(next.body.viewer.party.entryQr.svg)).toBe(
      `${SITE_ORIGIN}/${scene.slug}/grupo/${linkToken}`,
    );
  });

  it('RN06 - regenerado pela rota, o cookie antigo não recebe mais QR e o link novo traz o QR novo', async () => {
    const scene = await wedding();
    const old = scene.moreira.linkToken;
    const cookie = cookieOf(await exchange(scene.slug, old).expect(200));
    await site(scene.slug, cookie).expect(200);

    await http()
      .post(`/v1/weddings/${scene.weddingId}/parties/${scene.moreira.id}/regenerate-link`)
      .set('Cookie', scene.ana.cookie)
      .set('Origin', APP_ORIGIN)
      .expect(200);

    const stale = await site(scene.slug, cookie).expect(200);
    expect(stale.body.viewer).toMatchObject({ kind: 'visitor', party: null });
    expect(JSON.stringify(stale.body)).not.toContain('<svg');
    const { linkToken } = await db.party.findUniqueOrThrow({ where: { id: scene.moreira.id } });
    expect(linkToken).not.toBe(old);
    const next = await asParty({ slug: scene.slug, moreira: { linkToken } });
    expect(await read(next.body.viewer.party.entryQr.svg)).toBe(
      `${SITE_ORIGIN}/${scene.slug}/grupo/${linkToken}`,
    );
  });

  it('RN05 - grupo sem ninguém confirmado não vê o QR', async () => {
    const scene = await wedding();
    await db.guest.updateMany({
      where: { partyId: scene.moreira.id },
      data: { rsvpStatus: 'pending', respondedAt: null },
    });

    expect((await asParty(scene)).body.viewer.party.entryQr).toBeNull();
  });

  it('RN04 e RN05 - casamento sem data: a mesa aparece, o QR não', async () => {
    const scene = await wedding();
    await scene.change({ eventDate: null });

    const { party } = (await asParty(scene)).body.viewer;

    expect(party.table).toEqual({ together: 'Mesa 7' });
    expect(party.entryQr).toBeNull();
  });

  it('RN04, RN05 e RN09 - no pós-evento dentro da janela, a mesa e o QR seguem', async () => {
    const scene = await wedding();
    await scene.change({ status: 'post_event' });
    clock = at(1, '09:00');

    const { party } = (await asParty(scene)).body.viewer;

    expect(party.table).toEqual({ together: 'Mesa 7' });
    expect(party.entryQr).not.toBeNull();
  });

  it.each([
    ['bloqueado', { blockedAt: new Date() }, 423],
    ['em rascunho', { status: 'draft' as const, publishedAt: null }, 404],
    [
      'expirado',
      {
        status: 'expired' as const,
        eventDate: new Date(Date.now() - 20 * DAY_MS),
        endDate: new Date(Date.now() - 10 * DAY_MS),
        graceUntil: new Date(Date.now() - 3 * DAY_MS),
        expiredAt: new Date(Date.now() - 2 * DAY_MS),
      },
      410,
    ],
  ])('RN09 - site %s: a página de sistema, sem mesa nem QR', async (_, data, status) => {
    const scene = await wedding();
    const cookie = cookieOf(await exchange(scene.slug, scene.moreira.linkToken).expect(200));
    await scene.change(data);

    const response = await site(scene.slug, cookie).expect(status);

    expect(JSON.stringify(response.body)).not.toContain('Mesa 7');
    expect(JSON.stringify(response.body)).not.toContain('<svg');
  });

  it('RN07 - na janela, abrir o link identifica o grupo e não marca visualizado', async () => {
    const scene = await wedding();
    await db.party.update({
      where: { id: scene.moreira.id },
      data: { deliveryStatus: 'sent', sentAt: new Date() },
    });

    for (const instant of [at(-1, '00:00'), at(0, '18:00'), at(1, '11:59')]) {
      clock = instant;
      const { body } = await asParty(scene);
      expect(body.viewer.kind).toBe('party');
    }

    const party = await db.party.findUniqueOrThrow({ where: { id: scene.moreira.id } });
    expect(party.firstViewedAt).toBeNull();
    expect(party.deliveryStatus).toBe('sent');
  });

  it.each([
    [-2, '23:59'],
    [1, '12:00'],
  ])('RN07 - fora da janela (dia %i às %s), abrir o link marca como sempre', async (day, time) => {
    const scene = await wedding();
    clock = at(day, time);

    await exchange(scene.slug, scene.moreira.linkToken).expect(200);

    const party = await db.party.findUniqueOrThrow({ where: { id: scene.moreira.id } });
    expect(party.firstViewedAt).not.toBeNull();
    expect(party.deliveryStatus).toBe('viewed');
  });

  it('RN10 - abrir o próprio link no dia não grava chegada', async () => {
    const scene = await wedding();

    await asParty(scene);

    expect(
      await db.guest.count({ where: { weddingId: scene.weddingId, checkedInAt: { not: null } } }),
    ).toBe(0);
  });

  it('RN08 - prévia como grupo com a chave da mesa desligada: a mesa com o motivo, o marcador do QR e nenhum token', async () => {
    const scene = await wedding({ showTable: false });

    const { body } = await asPreview(scene, { mode: 'party', partyId: scene.moreira.id });

    expect(body.viewer.party).toEqual({
      name: 'Família Moreira',
      table: { together: 'Mesa 7', hidden: true },
      entryQr: null,
      entryQrPreview: true,
      tableHiddenReason: 'setting_off',
    });
    const text = JSON.stringify(body);
    expect(text).not.toContain(scene.moreira.linkToken);
    expect(text).not.toContain('<svg');
    expect(text).not.toContain('Rafaela');
    expect(
      (await db.party.findUniqueOrThrow({ where: { id: scene.moreira.id } })).firstViewedAt,
    ).toBeNull();
  });

  it('RN08 - prévia com a chave do QR desligada: sem o marcador; com a mesa ligada antes da janela, sem motivo', async () => {
    const scene = await wedding({ showQr: false });
    clock = at(-30, '12:00');

    const { body } = await asPreview(scene, { mode: 'party', partyId: scene.moreira.id });

    expect(body.viewer.party).toMatchObject({
      table: { together: 'Mesa 7', hidden: false },
      entryQr: null,
      entryQrPreview: false,
      tableHiddenReason: null,
    });
  });

  it('decisão 459(9) - prévia depois da janela: after_window; com a chave desligada vale setting_off', async () => {
    const scene = await wedding();
    clock = at(1, '12:00');
    const preview = () => asPreview(scene, { mode: 'party', partyId: scene.moreira.id });

    expect((await preview()).body.viewer.party).toMatchObject({
      table: { together: 'Mesa 7', hidden: false },
      tableHiddenReason: 'after_window',
    });

    await scene.change({ showTableOnSite: false });
    expect((await preview()).body.viewer.party.tableHiddenReason).toBe('setting_off');
  });

  it('RN08 - prévia como grupo sem ninguém sentado: sem mesa e sem motivo', async () => {
    const scene = await wedding({ showTable: false });
    await db.guest.updateMany({
      where: { partyId: scene.moreira.id },
      data: { seatingTableId: null },
    });

    const { body } = await asPreview(scene, { mode: 'party', partyId: scene.moreira.id });

    expect(body.viewer.party).toMatchObject({ table: null, tableHiddenReason: null });
  });

  it('RN03 e RN08 - a prévia também só leva quem marcou Vou: sem pendente, vaga, lixeira nem mesa removida', async () => {
    const scene = await wedding();
    const removed = await table(scene.weddingId, 'Padrinhos');
    await scene.seat(scene.celia.id, { seatingTableId: removed.id });
    await db.seatingTable.update({ where: { id: removed.id }, data: { deletedAt: new Date() } });
    await scene.seat(scene.pedro.id, { rsvpStatus: 'pending' });
    await guest(scene.moreira, null, { rsvp: 'pending', tableId: scene.seven.id, order: 4 });
    const trashed = await guest(scene.moreira, 'Marta', { tableId: scene.seven.id, order: 5 });
    await db.guest.update({ where: { id: trashed.id }, data: { deletedAt: new Date() } });

    const { body } = await asPreview(scene, { mode: 'party', partyId: scene.moreira.id });

    expect(body.viewer.party.table).toEqual({
      guests: [{ name: 'Luiz', table: 'Mesa 7' }],
      hidden: false,
    });
  });

  it('RN01 - com a chave da mesa desligada, o nome da mesa nem sai da função do banco', async () => {
    const scene = await wedding({ showTable: false });

    const [row] = await app.get(PrismaService).$queryRaw<[{ view: { confirmed: unknown[] } }]>`
      SELECT site_party_view(${scene.weddingId}::uuid, ${scene.moreira.id}::uuid, 1) AS view`;

    expect(row.view.confirmed).toEqual([
      { name: 'Luiz', table: null },
      { name: 'Célia', table: null },
      { name: 'Pedro', table: null },
    ]);
  });

  it('RN08 - a prévia como visitante não traz mesa nem QR', async () => {
    const scene = await wedding();

    const { body } = await asPreview(scene, { mode: 'visitor' });

    expect(body.viewer.party).toBeNull();
    expect(JSON.stringify(body)).not.toContain('Mesa 7');
    expect(JSON.stringify(body)).not.toContain('<svg');
  });

  it('RN06 - a função do token só responde ao grupo válido, com a chave ligada, alguém confirmado e o site no ar', async () => {
    const scene = await wedding();
    const other = await wedding();
    const entryToken = async (weddingId = scene.weddingId, version = 1) => {
      const [row] = await app.get(PrismaService).$queryRaw<[{ token: string | null }]>`
        SELECT site_party_entry_token(
          ${weddingId}::uuid, ${scene.moreira.id}::uuid, ${version}::int) AS token`;
      return row.token;
    };

    expect(await entryToken()).toBe(scene.moreira.linkToken);
    expect(await entryToken(other.weddingId)).toBeNull();
    expect(await entryToken(scene.weddingId, 2)).toBeNull();

    await scene.change({ showQrOnSite: false });
    expect(await entryToken()).toBeNull();
    await scene.change({ showQrOnSite: true, blockedAt: new Date() });
    expect(await entryToken()).toBeNull();
    await scene.change({ blockedAt: null });

    await db.guest.updateMany({
      where: { partyId: scene.moreira.id },
      data: { deletedAt: new Date() },
    });
    expect(await entryToken()).toBeNull();
    await db.guest.updateMany({
      where: { partyId: scene.moreira.id },
      data: { deletedAt: null },
    });
    await db.party.update({ where: { id: scene.moreira.id }, data: { deletedAt: new Date() } });
    expect(await entryToken()).toBeNull();
  });

  it('RN06 e decisão 407 - só o kore_app executa a função do token', async () => {
    const [row] = await db.$queryRaw<[Record<string, boolean>]>`
      SELECT
        has_function_privilege('kore_app', f.oid, 'EXECUTE') AS app,
        has_function_privilege('kore_party', f.oid, 'EXECUTE') AS party,
        has_function_privilege('kore_event_staff', f.oid, 'EXECUTE') AS staff,
        has_function_privilege('kore_support', f.oid, 'EXECUTE') AS support
      FROM pg_proc f WHERE f.proname = 'site_party_entry_token'`;

    expect(row).toEqual({ app: true, party: false, staff: false, support: false });
  });
});
