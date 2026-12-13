import { INestApplication, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { GIFT_CLOCK } from '@/modules/gifts/application/ports/gift-clock.port';
import { TRASH_PURGE, type TrashPurge } from '@/modules/guests/application/ports/trash-purge.port';
import {
  ACCESS_IP_LOG_WRITER,
  type AccessIpLogWriter,
} from '@/modules/logs/application/ports/access-ip-log-writer.port';
import {
  PRODUCT_EVENT_RECORDER,
  type ProductEventRecorder,
} from '@/modules/product-events/application/ports/product-event-recorder.port';
import { WeddingPseudonymizer } from '@/modules/product-events/infrastructure/providers/wedding-pseudonymizer';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { GiftWithdrawRateLimit } from '@/shared/rate-limit/gift-withdraw-rate-limit';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';
import { textWithoutIds } from '../support/harness/text-without-ids';

const APP_ORIGIN = 'http://localhost:5173';
const SITE_ORIGIN = process.env.SITE_URL ?? 'http://localhost:5174';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** O relógio das rotas e do expurgo: fixo, e trocado pelo teste. */
const NOW = new Date('2026-10-01T15:00:00Z');
let now = NOW;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ahead = (ms: number) => new Date(NOW.getTime() + ms);
/** Um segundo depois, para um aviso ser mais novo que o outro. */
const tick = () => (now = new Date(now.getTime() + 1000));

const ip = () => `198.51.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

type Party = Awaited<ReturnType<Awaited<ReturnType<typeof scenarioOf>>['createParty']>>;
type Scenario = Awaited<ReturnType<typeof scenarioOf>>;

let app: INestApplication;
let db: BackofficePrismaService;
const http = () => request(app.getHttpServer());

/** Ana & Marcos publicado, com a chave ativa, o item, a cota e a Família Rocha. */
async function scenarioOf() {
  const ana = await signedInUser({ app, name: 'Ana' });
  const juliana = await signedInUser({ app, name: 'Juliana Prado' });
  const { weddingId } = await seedWedding({
    db,
    ownerId: ana.userId,
    collaboratorIds: [juliana.userId],
  });
  const slug = `informados-${randomUUID().slice(0, 8)}`;
  await db.wedding.update({
    where: { id: weddingId },
    data: {
      slug,
      status: 'published',
      publishedAt: ago(DAY),
      publicationSource: 'courtesy',
      eventDate: new Date('2027-05-15T00:00:00Z'),
      endDate: new Date('2027-08-15T00:00:00Z'),
    },
  });
  await db.section.updateMany({ where: { weddingId, type: 'gifts' }, data: { enabled: true } });
  await db.pixKey.create({
    data: {
      weddingId,
      keyType: 'email',
      kind: 'first',
      keyEncrypted: 'cifrado',
      keyHash: `hash-${randomUUID()}`,
      keyMasked: 'ana***@gmail.com',
      holderName: 'Ana Beatriz Moreira',
      city: 'Campinas',
      status: 'active',
      confirmedAt: ago(HOUR),
      activeFrom: ago(HOUR),
    },
  });
  const item = await db.gift.create({
    data: { weddingId, kind: 'item', title: 'Jogo de panelas', amountCents: 45_000, position: 1 },
  });
  const fund = await db.gift.create({
    data: {
      weddingId,
      kind: 'fund',
      title: 'Lua de mel',
      suggestedAmountsCents: [10_000],
      position: 2,
    },
  });

  const createParty = async (name: string, names: string[], plusOneSlots = 0) => {
    const created = await http()
      .post(`/v1/weddings/${weddingId}/parties`)
      .set('Cookie', ana.cookie)
      .set('Origin', APP_ORIGIN)
      .send({
        name,
        guests: names.map((guest) => ({ name: guest, ageGroup: 'adult' })),
        ...(plusOneSlots > 0 ? { plusOneSlots } : {}),
      })
      .expect(201);
    const party = await db.party.findUniqueOrThrow({ where: { id: created.body.id } });
    const from = ip();
    const session = await http()
      .post(`/v1/sites/${slug}/party-session`)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', from)
      .send({ token: party.linkToken })
      .expect(200);
    const cookie = ([] as string[]).concat(session.headers['set-cookie'])[0].split(';')[0];
    const guests = await db.guest.findMany({
      where: { partyId: party.id },
      orderBy: [{ isPlusOne: 'asc' }, { joinedPartyAt: 'asc' }, { id: 'asc' }],
    });
    return { id: party.id, cookie, from, guests };
  };
  const rocha = await createParty('Família Rocha', ['Bruno Lima', 'Célia Rocha'], 1);
  return { ana, juliana, weddingId, slug, item, fund, createParty, rocha };
}

interface Send {
  giftId?: string;
  key?: string;
  body?: Record<string, unknown>;
  from?: string;
}

const declare = (scenario: Scenario, party: Party, send: Send = {}) =>
  http()
    .post(`/v1/sites/${scenario.slug}/gifts/${send.giftId ?? scenario.fund.id}/declarations`)
    .set('Origin', SITE_ORIGIN)
    .set('Cookie', party.cookie)
    .set('X-Forwarded-For', send.from ?? party.from)
    .set('Idempotency-Key', send.key ?? randomUUID())
    .send({ signedByGuestId: party.guests[0].id, amountCents: 50_000, ...send.body });

const withdraw = (slug: string, party: Party, id: string, from = party.from) =>
  http()
    .delete(`/v1/sites/${slug}/gift-declarations/${id}`)
    .set('Origin', SITE_ORIGIN)
    .set('Cookie', party.cookie)
    .set('X-Forwarded-For', from);

const list = (slug: string, cookie?: string) => {
  const call = http().get(`/v1/sites/${slug}/gifts`).set('Origin', SITE_ORIGIN);
  return (cookie ? call.set('Cookie', cookie) : call).set('X-Forwarded-For', ip());
};

const mineOf = async (scenario: Scenario, cookie: string, giftId = scenario.fund.id) =>
  (
    (await list(scenario.slug, cookie).expect(200)).body.items as {
      id: string;
      myDeclaration: { id: string; amountCents: number } | null;
    }[]
  ).find((gift) => gift.id === giftId)!.myDeclaration;

/** O cookie da prévia como a Família Rocha, gerada por quem é do casamento. */
async function previewAsParty(scenario: Scenario, member: string) {
  const link = await http()
    .post(`/v1/weddings/${scenario.weddingId}/site-previews`)
    .set('Cookie', member)
    .set('Origin', APP_ORIGIN)
    .send({ mode: 'party', partyId: scenario.rocha.id })
    .expect(201);
  const token = new URL((link.body as { url: string }).url).searchParams.get('previa')!;
  const session = await http()
    .post(`/v1/sites/${scenario.slug}/preview-session`)
    .set('Origin', SITE_ORIGIN)
    .set('X-Forwarded-For', ip())
    .send({ token })
    .expect(200);
  return ([] as string[])
    .concat(session.headers['set-cookie'] ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
}

const countOf = (weddingId: string) => db.declaredGift.count({ where: { weddingId } });

/**
 * Presentes informados pelo grupo (Presentes informados RN01 a RN05 e RN13 a
 * RN15; decisões 375, 379, 381(8) e 382(5)).
 */
describe('Presentes informados pelo grupo (banco real)', () => {
  beforeAll(async () => {
    app = await createTestApp({
      override: (builder) => builder.overrideProvider(GIFT_CLOCK).useValue({ now: () => now }),
    });
    db = app.get(BackofficePrismaService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    now = NOW;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('decisões 452 e 453 - sem IP válido no X-Forwarded-For, o presente é informado, o gravador do log de IP não é chamado e sai um aviso', async () => {
    const record = jest.spyOn(
      app.get<AccessIpLogWriter>(ACCESS_IP_LOG_WRITER, { strict: false }),
      'record',
    );
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const scenario = await scenarioOf();

    await declare(scenario, scenario.rocha, { from: 'not-an-ip' }).expect(201);

    expect(record).not.toHaveBeenCalled();
    expect(
      warn.mock.calls.filter(([message]) => String(message).startsWith('access_ip_log')),
    ).toEqual([
      [
        'access_ip_log não gravado em POST /v1/sites/{slug}/gifts/{giftId}/declarations: sem IP válido.',
      ],
    ]);
  });

  it('RN03, RN04 e RN14 - informar grava o aviso com o título; o acesso é registrado e o primeiro do casamento é medido uma vez, sem valor', async () => {
    const scenario = await scenarioOf();
    const { weddingId, slug, fund, item, rocha } = scenario;
    const access = jest.spyOn(app.get<AccessIpLogWriter>(ACCESS_IP_LOG_WRITER), 'record');
    const events = jest.spyOn(app.get<ProductEventRecorder>(PRODUCT_EVENT_RECORDER), 'record');

    const response = await declare(scenario, rocha, {
      body: { message: '  Aproveitem muito!\r\nBeijos ' },
    }).expect(201);

    expect(response.body).toEqual({
      id: expect.any(String),
      giftId: fund.id,
      giftTitle: 'Lua de mel',
      signedByGuestId: rocha.guests[0].id,
      amountCents: 50_000,
      message: 'Aproveitem muito!\nBeijos',
      createdAt: expect.any(String),
    });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['access-control-allow-origin']).toBe(SITE_ORIGIN);
    expect(
      await db.declaredGift.findUniqueOrThrow({ where: { id: response.body.id } }),
    ).toMatchObject({ weddingId, partyId: rocha.id, withdrawnAt: null, hiddenAt: null });

    // O valor do item é editável, e o preço continua.
    await declare(scenario, rocha, { giftId: item.id, body: { amountCents: 20_000 } }).expect(201);
    expect((await db.gift.findUniqueOrThrow({ where: { id: item.id } })).amountCents).toBe(45_000);

    expect(access.mock.calls.map(([{ entry }]) => entry)).toEqual([
      expect.objectContaining({
        action: 'gift.declared',
        actorKind: 'party',
        partyId: rocha.id,
        ip: rocha.from,
      }),
      expect.objectContaining({ action: 'gift.declared' }),
    ]);
    expect(events.mock.calls.map(([{ event }]) => event)).toEqual([
      { name: 'primeiro_presente_informado', weddingId },
    ]);
    expect(
      (await db.weddingStats.findUniqueOrThrow({ where: { weddingId } })).firstGiftDeclaredAt,
    ).not.toBeNull();
    const weddingRef = app.get(WeddingPseudonymizer).weddingRef({ weddingId });
    expect(
      await db.productEvent.findMany({
        where: { weddingRef, name: 'primeiro_presente_informado' },
      }),
    ).toEqual([expect.objectContaining({ props: null })]);

    // O CORS do site aceita o cabeçalho da chave no preflight.
    const preflight = await http()
      .options(`/v1/sites/${slug}/gifts/${fund.id}/declarations`)
      .set('Origin', SITE_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,idempotency-key')
      .expect(204);
    expect(preflight.headers['access-control-allow-headers']).toContain('idempotency-key');
  });

  it('RN01, RN03 e RN05 - o grupo recebe quem pode assinar e o último aviso dele; o visitante e o outro grupo não', async () => {
    const scenario = await scenarioOf();
    const { slug, rocha, createParty } = scenario;
    const silva = await createParty('Família Silva', ['Joana Silva']);
    await declare(scenario, rocha, { body: { amountCents: 10_000 } }).expect(201);
    tick();
    const last = await declare(scenario, rocha, { body: { amountCents: 20_000 } }).expect(201);

    const mine = await list(slug, rocha.cookie).expect(200);

    // Só os convidados com nome, sem a vaga de acompanhante.
    expect(mine.body.signers).toEqual([
      { id: rocha.guests[0].id, name: 'Bruno Lima' },
      { id: rocha.guests[1].id, name: 'Célia Rocha' },
    ]);
    expect(await mineOf(scenario, rocha.cookie)).toEqual({
      id: last.body.id,
      amountCents: 20_000,
      createdAt: last.body.createdAt,
    });
    expect(await mineOf(scenario, rocha.cookie, scenario.item.id)).toBeNull();
    expect(await mineOf(scenario, silva.cookie)).toBeNull();
    const visitor = await list(slug).expect(200);
    expect(visitor.body.signers).toBeNull();
    expect(JSON.stringify(visitor.body)).not.toContain(last.body.id);
    expect(
      (visitor.body.items as { myDeclaration: unknown }[]).map((gift) => gift.myDeclaration),
    ).toEqual([null, null]);
  });

  it('RN01 e RN08 - na prévia nada é gravado; a pessoa dona vê o aviso do grupo, a colaboradora só quem assina', async () => {
    const scenario = await scenarioOf();
    const { slug, weddingId, rocha, ana, juliana } = scenario;
    const sent = await declare(scenario, rocha).expect(201);
    const owner = await previewAsParty(scenario, ana.cookie);
    const planner = await previewAsParty(scenario, juliana.cookie);

    expect(await mineOf(scenario, owner)).toMatchObject({ id: sent.body.id });
    expect(await mineOf(scenario, planner)).toBeNull();
    const view = await list(slug, planner).expect(200);
    expect(view.body.signers).toHaveLength(2);
    expect(textWithoutIds(view.body)).not.toContain('50000');

    for (const cookie of [owner, planner]) {
      const asPreview = { ...rocha, cookie: `${cookie}; ${rocha.cookie}` };
      expect((await declare(scenario, asPreview).expect(403)).body.error).toBe('PREVIEW_READ_ONLY');
      expect((await withdraw(slug, asPreview, sent.body.id).expect(403)).body.error).toBe(
        'PREVIEW_READ_ONLY',
      );
    }
    expect(await countOf(weddingId)).toBe(1);
  });

  it('RN01 - sem o cookie do grupo, ou sem Origin, nada é gravado', async () => {
    const scenario = await scenarioOf();
    const { weddingId, rocha } = scenario;

    const visitor = await declare(scenario, { ...rocha, cookie: 'x=1' }).expect(401);
    expect(visitor.body.error).toBe('PARTY_SESSION_INVALID');
    const foreign = await declare(scenario, rocha)
      .set('Origin', 'https://outro.example')
      .expect(403);
    expect(foreign.body.error).toBe('ORIGIN_NOT_ALLOWED');
    expect(await countOf(weddingId)).toBe(0);
  });

  it('RN02 - no pós-evento vale; presente encerrado, na lixeira, de outro casamento ou seção desligada é GIFT_NOT_FOUND; sem chave, PIX_KEY_UNAVAILABLE', async () => {
    const scenario = await scenarioOf();
    const other = await scenarioOf();
    const { weddingId, item, fund, rocha } = scenario;
    await db.wedding.update({ where: { id: weddingId }, data: { status: 'post_event' } });
    await declare(scenario, rocha).expect(201);

    await db.gift.update({ where: { id: item.id }, data: { closedAt: NOW } });
    await db.gift.update({ where: { id: fund.id }, data: { deletedAt: NOW } });
    for (const giftId of [item.id, fund.id, other.fund.id, randomUUID(), 'abc']) {
      const refused = await declare(scenario, rocha, { giftId }).expect(404);
      expect(refused.body.error).toBe('GIFT_NOT_FOUND');
      expect(refused.headers['cache-control']).toBe('private, no-store');
    }
    await db.gift.update({ where: { id: fund.id }, data: { deletedAt: null } });
    await db.section.updateMany({ where: { weddingId, type: 'gifts' }, data: { enabled: false } });
    expect((await declare(scenario, rocha).expect(404)).body.error).toBe('GIFT_NOT_FOUND');
    await db.section.updateMany({ where: { weddingId, type: 'gifts' }, data: { enabled: true } });
    await db.pixKey.updateMany({
      where: { weddingId },
      data: { status: 'pending_activation', activeFrom: ahead(HOUR) },
    });
    expect((await declare(scenario, rocha).expect(409)).body.error).toBe('PIX_KEY_UNAVAILABLE');
    expect(await countOf(weddingId)).toBe(1);
  });

  it('RN02 - na carência, o grupo informa e desfaz', async () => {
    const scenario = await scenarioOf();
    const { weddingId, slug, rocha } = scenario;
    await db.wedding.update({
      where: { id: weddingId },
      data: { status: 'grace', graceUntil: new Date('2027-09-15') },
    });

    const sent = await declare(scenario, rocha).expect(201);
    await withdraw(slug, rocha, sent.body.id).expect(204);

    expect(
      (await db.declaredGift.findUniqueOrThrow({ where: { id: sent.body.id } })).withdrawnAt,
    ).not.toBeNull();
  });

  it.each([
    [
      'rascunho',
      { status: 'draft' as const, publishedAt: null, publicationSource: null, endDate: null },
      404,
      'SITE_NOT_FOUND',
    ],
    ['bloqueado', { blockedAt: NOW }, 423, 'SITE_UNAVAILABLE'],
    ['expirado', { status: 'expired' as const }, 409, 'SITE_EXPIRED'],
    ['com a exclusão agendada', { deletionScheduledFor: ahead(7 * DAY) }, 409, 'SITE_EXPIRED'],
  ])('RN15 - %s: não informa nem desfaz', async (_, data, status, error) => {
    const scenario = await scenarioOf();
    const { weddingId, slug, rocha } = scenario;
    const sent = await declare(scenario, rocha).expect(201);
    await db.wedding.update({ where: { id: weddingId }, data });

    expect((await declare(scenario, rocha).expect(status)).body.error).toBe(error);
    expect((await withdraw(slug, rocha, sent.body.id).expect(status)).body.error).toBe(error);

    expect(await db.declaredGift.findMany({ where: { weddingId } })).toEqual([
      expect.objectContaining({ withdrawnAt: null }),
    ]);
  });

  it('RN03 - quem assina é um convidado com nome do grupo; valor de R$ 1 a R$ 20.000; mensagem até 500, sem caractere de controle', async () => {
    const scenario = await scenarioOf();
    const { weddingId, rocha, createParty } = scenario;
    const silva = await createParty('Família Silva', ['Joana Silva']);
    const [bruno, celia, slot] = rocha.guests;
    await db.guest.update({ where: { id: celia.id }, data: { deletedAt: NOW } });
    await db.guest.update({ where: { id: slot.id }, data: { name: 'Acompanhante' } });

    for (const signedByGuestId of [silva.guests[0].id, celia.id, slot.id, randomUUID()]) {
      const refused = await declare(scenario, rocha, { body: { signedByGuestId } }).expect(400);
      expect(refused.body.errors).toEqual([
        expect.objectContaining({ path: 'signedByGuestId', code: 'SIGNER_INVALID' }),
      ]);
    }
    for (const [body, path, code] of [
      [{ amountCents: 99 }, 'amountCents', 'MIN'],
      [{ amountCents: 2_000_001 }, 'amountCents', 'MAX'],
      [{ amountCents: 150.5 }, 'amountCents', 'IS_INT'],
      [{ amountCents: undefined }, 'amountCents', 'IS_INT'],
      [{ message: 'a'.repeat(501) }, 'message', 'MAX_LENGTH'],
      [{ message: 'oi\u0000' }, 'message', 'MATCHES'],
      [{ message: null }, 'message', 'IS_STRING'],
      [{ signedByGuestId: 'bruno' }, 'signedByGuestId', 'IS_UUID'],
    ] as const) {
      const refused = await declare(scenario, rocha, { body }).expect(400);
      expect(refused.body.errors).toContainEqual(expect.objectContaining({ path, code }));
    }
    expect(await countOf(weddingId)).toBe(0);

    const edge = await declare(scenario, rocha, {
      body: { signedByGuestId: bruno.id, amountCents: 100, message: `  ${'a'.repeat(500)}  ` },
    }).expect(201);
    expect(edge.body.message).toHaveLength(500);
    const blank = await declare(scenario, rocha, {
      body: { amountCents: 2_000_000, message: '   ' },
    }).expect(201);
    expect(blank.body.message).toBeNull();
  });

  it('RN04 - a repetição devolve o aviso original, mesmo desfeito ou com o presente fora da lista; outro corpo, presente ou grupo é IDEMPOTENCY_KEY_REUSED', async () => {
    const scenario = await scenarioOf();
    const { weddingId, slug, fund, item, rocha, createParty } = scenario;
    const silva = await createParty('Família Silva', ['Joana Silva']);
    const key = randomUUID();
    const first = await declare(scenario, rocha, { key }).expect(201);

    const again = await declare(scenario, rocha, { key: key.toUpperCase() }).expect(201);
    expect(again.body).toEqual(first.body);
    for (const send of [
      () => declare(scenario, rocha, { key, body: { amountCents: 60_000 } }),
      () => declare(scenario, rocha, { key, giftId: item.id }),
      () => declare(scenario, silva, { key }),
    ])
      expect((await send().expect(422)).body.error).toBe('IDEMPOTENCY_KEY_REUSED');

    await withdraw(slug, rocha, first.body.id).expect(204);
    await db.gift.update({ where: { id: fund.id }, data: { closedAt: NOW } });
    expect((await declare(scenario, rocha, { key }).expect(201)).body).toEqual(first.body);
    expect(await countOf(weddingId)).toBe(1);

    const missing = await declare(scenario, rocha, { key: 'nao-e-uuid' }).expect(400);
    expect(missing.body.error).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('RN04 - dois envios iguais ao mesmo tempo: um aviso só, com o mesmo id', async () => {
    const scenario = await scenarioOf();
    const { weddingId, rocha } = scenario;
    const key = randomUUID();

    const [a, b] = await Promise.all([
      declare(scenario, rocha, { key }).expect(201),
      declare(scenario, rocha, { key }).expect(201),
    ]);

    expect(a.body.id).toBe(b.body.id);
    expect(await countOf(weddingId)).toBe(1);
  });

  it('RN04 - o 11º do grupo na hora é 429, contando os desfeitos e vindo de outro IP; passada a hora do primeiro, volta a aceitar', async () => {
    const scenario = await scenarioOf();
    const { weddingId, slug, rocha, createParty } = scenario;
    const silva = await createParty('Família Silva', ['Joana Silva']);
    const sent: string[] = [];
    const send = async () =>
      sent.push((await declare(scenario, rocha).expect(201)).body.id as string);
    await send();
    now = ahead(HOUR / 6);
    for (let n = 1; n < 9; n++) await send();
    await withdraw(slug, rocha, sent[0]).expect(204);
    await withdraw(slug, rocha, sent[1]).expect(204);

    // Com 9, dois ao mesmo tempo: só um cabe (o grupo fica travado).
    const statuses = (
      await Promise.all([declare(scenario, rocha), declare(scenario, rocha, { from: ip() })])
    ).map((response) => response.status);
    expect(statuses.sort()).toEqual([201, 429]);
    const refused = await declare(scenario, rocha, { from: ip() }).expect(429);
    expect(refused.body.error).toBe('RATE_LIMITED');
    await declare(scenario, silva).expect(201);

    now = ahead(HOUR - 1);
    await declare(scenario, rocha).expect(429);
    // Uma hora depois do primeiro, só ele saiu da conta.
    now = ahead(HOUR);
    await declare(scenario, rocha).expect(201);
    await declare(scenario, rocha).expect(429);
    expect(await countOf(weddingId)).toBe(12);
  });

  it('RN05 - desfazer age no próprio aviso, mesmo oculto, e o anterior volta a ser o do grupo; o item continua na lista', async () => {
    const scenario = await scenarioOf();
    const { weddingId, slug, rocha, createParty, ana } = scenario;
    const silva = await createParty('Família Silva', ['Joana Silva']);
    const older = await declare(scenario, rocha, { body: { amountCents: 10_000 } }).expect(201);
    tick();
    const newer = await declare(scenario, rocha, { body: { amountCents: 20_000 } }).expect(201);
    await db.declaredGift.update({
      where: { id: newer.body.id },
      data: { hiddenAt: NOW, hiddenByUserId: ana.userId },
    });
    expect(await mineOf(scenario, rocha.cookie)).toMatchObject({ id: newer.body.id });

    const other = await withdraw(slug, silva, newer.body.id).expect(404);
    expect(other.body.error).toBe('DECLARATION_NOT_FOUND');
    await withdraw(slug, rocha, newer.body.id).expect(204);

    expect(await mineOf(scenario, rocha.cookie)).toMatchObject({ id: older.body.id });
    expect(
      (await db.declaredGift.findUniqueOrThrow({ where: { id: newer.body.id } })).withdrawnAt,
    ).not.toBeNull();
    expect(
      (await db.declaredGift.findUniqueOrThrow({ where: { id: older.body.id } })).withdrawnAt,
    ).toBeNull();
    for (const id of [newer.body.id as string, randomUUID(), 'abc'])
      expect((await withdraw(slug, rocha, id).expect(404)).body.error).toBe(
        'DECLARATION_NOT_FOUND',
      );
    expect(await countOf(weddingId)).toBe(2);
  });

  it('RN02 e RN05 - com o presente fora da lista ou sem chave, não desfaz', async () => {
    const scenario = await scenarioOf();
    const { weddingId, slug, fund, rocha } = scenario;
    const sent = await declare(scenario, rocha).expect(201);

    await db.gift.update({ where: { id: fund.id }, data: { closedAt: NOW } });
    expect((await withdraw(slug, rocha, sent.body.id).expect(404)).body.error).toBe(
      'DECLARATION_NOT_FOUND',
    );
    await db.gift.update({ where: { id: fund.id }, data: { closedAt: null } });
    await db.pixKey.deleteMany({ where: { weddingId } });
    expect((await withdraw(slug, rocha, sent.body.id).expect(409)).body.error).toBe(
      'PIX_KEY_UNAVAILABLE',
    );
    expect(
      (await db.declaredGift.findUniqueOrThrow({ where: { id: sent.body.id } })).withdrawnAt,
    ).toBeNull();
  });

  it('RN05 - o 21º desfazer do mesmo IP e grupo no minuto é 429', async () => {
    const scenario = await scenarioOf();
    const { slug, rocha } = scenario;
    for (let n = 0; n < 20; n++) await withdraw(slug, rocha, randomUUID()).expect(404);

    expect((await withdraw(slug, rocha, randomUUID()).expect(429)).body.error).toBe('RATE_LIMITED');
    await withdraw(slug, rocha, randomUUID(), ip()).expect(404);
  });

  it('decisões 452 e 453 - sem IP válido no X-Forwarded-For, o limite do Desfazer conta pelo endereço do socket', async () => {
    const scenario = await scenarioOf();
    const hit = jest.spyOn(GiftWithdrawRateLimit.prototype, 'hit');

    await withdraw(scenario.slug, scenario.rocha, randomUUID(), 'not-an-ip');

    expect(hit.mock.calls.map(([input]) => input.ip)).toEqual([
      expect.stringMatching(/^(::ffff:)?127\.0\.0\.1$|^::1$/),
    ]);
  });

  it('RN13 - o expurgo da lixeira apaga quem assinou e a mensagem antes do grupo e do convidado; o presente, o valor e a data ficam', async () => {
    const scenario = await scenarioOf();
    const { weddingId, rocha, createParty } = scenario;
    const silva = await createParty('Família Silva', ['Joana Silva', 'Pedro Silva', 'Rita Silva']);
    const duarte = await createParty('Família Duarte', ['Carla Duarte']);
    const message = { message: 'Com carinho, Bruno' };
    const gone = await declare(scenario, rocha, { body: message }).expect(201);
    tick();
    const signer = await declare(scenario, silva, { body: message }).expect(201);
    tick();
    const other = await declare(scenario, silva, {
      body: { ...message, signedByGuestId: silva.guests[1].id },
    }).expect(201);
    // Quem assinou pelo grupo expurgado e depois mudou de grupo.
    tick();
    const moved = await declare(scenario, rocha, {
      body: { ...message, signedByGuestId: rocha.guests[1].id },
    }).expect(201);
    await db.guest.update({ where: { id: rocha.guests[1].id }, data: { partyId: duarte.id } });
    // E quem assinou por outro grupo e depois entrou no expurgado.
    tick();
    const joined = await declare(scenario, silva, {
      body: { ...message, signedByGuestId: silva.guests[2].id },
    }).expect(201);
    await db.guest.update({ where: { id: silva.guests[2].id }, data: { partyId: rocha.id } });
    const old = ago(40 * DAY);
    await db.party.update({ where: { id: rocha.id }, data: { deletedAt: old } });
    await db.guest.update({ where: { id: silva.guests[0].id }, data: { deletedAt: old } });
    const rows = () =>
      db.declaredGift.findMany({ where: { weddingId }, orderBy: { createdAt: 'asc' } });
    // Na lixeira, o aviso fica intacto.
    expect((await rows()).every((row) => row.message !== null)).toBe(true);

    const worker = await createTestWorker();
    try {
      await worker.get<TrashPurge>(TRASH_PURGE).purgeDue({ now: NOW });
    } finally {
      await worker.close();
    }

    const kept = { giftTitle: 'Lua de mel', amountCents: 50_000 };
    const blank = { signedByGuestId: null, message: null };
    expect(await rows()).toEqual([
      expect.objectContaining({ ...kept, ...blank, id: gone.body.id, partyId: null }),
      expect.objectContaining({ ...kept, ...blank, id: signer.body.id, partyId: silva.id }),
      expect.objectContaining({
        id: other.body.id,
        signedByGuestId: silva.guests[1].id,
        message: 'Com carinho, Bruno',
      }),
      expect.objectContaining({ ...kept, ...blank, id: moved.body.id, partyId: null }),
      expect.objectContaining({ ...kept, ...blank, id: joined.body.id, partyId: silva.id }),
    ]);
  });

  it('RN13 - pedido do titular: os avisos assinados pela pessoa saem inteiros, os de outra pessoa do grupo ficam; era a única, saem todos', async () => {
    const scenario = await scenarioOf();
    const { weddingId, rocha, createParty } = scenario;
    const silva = await createParty('Família Silva', ['Joana Silva']);
    const [bruno, celia] = rocha.guests;
    await declare(scenario, rocha, { body: { signedByGuestId: bruno.id } }).expect(201);
    const stays = await declare(scenario, rocha, {
      body: { signedByGuestId: celia.id },
    }).expect(201);
    await declare(scenario, silva).expect(201);
    // Um aviso da Família Silva já sem assinatura também é dela.
    const blank = await declare(scenario, silva).expect(201);
    await db.declaredGift.update({
      where: { id: blank.body.id },
      data: { signedByGuestId: null },
    });
    const support = await staffUser({ app, role: 'support' });
    const erase = (guestId: string) =>
      http()
        .post(`/v1/admin/weddings/${weddingId}/guests/${guestId}/erase`)
        .set('Cookie', support.cookie)
        .set('Origin', APP_ORIGIN)
        .send({ requestChannel: 'email' })
        .expect(200);

    await erase(bruno.id);
    expect(await countOf(weddingId)).toBe(3);
    await erase(silva.guests[0].id);

    expect(await db.declaredGift.findMany({ where: { weddingId } })).toEqual([
      expect.objectContaining({ id: stays.body.id, signedByGuestId: celia.id }),
    ]);
  });
});
