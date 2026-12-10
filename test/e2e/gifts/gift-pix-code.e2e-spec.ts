import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { Logger, PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import { Writable } from 'node:stream';
import { getStorageToken, type ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import {
  ACCESS_IP_LOG_WRITER,
  type AccessIpLogWriter,
} from '@/modules/logs/application/ports/access-ip-log-writer.port';
import { GIFT_CLOCK } from '@/modules/gifts/application/ports/gift-clock.port';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { parseBrCode } from '@/shared/kernel/pix/br-code';
import { localDate } from '@/shared/kernel/time/local-date';
import { buildLoggerParams } from '@/shared/observability/logger.options';
import { REDIS_CLIENT } from '@/shared/redis/redis.module';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const SITE_ORIGIN = process.env.SITE_URL ?? 'http://localhost:5174';
const HOUR = 60 * 60_000;
/** O relógio das rotas (sugestão 3 da revisão do 5b): fixo, e trocado pelo teste. */
const NOW = new Date('2026-10-01T15:00:00Z');
const TODAY = localDate({ at: NOW, timezone: 'America/Sao_Paulo' });
let now = NOW;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ahead = (ms: number) => new Date(NOW.getTime() + ms);
const OLD_KEY = 'ana.moreira@gmail.com';
const NEW_KEY = 'nova.chave@gmail.com';

const ip = () => `198.51.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

/**
 * O código Pix de um presente (Presentes no site e Código Pix RN06 a RN10;
 * Chave Pix do casal RN07, RN16 e RN17; decisões 375, T4, 379 e 382, D6).
 */
describe('Código Pix de um presente (banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  let redis: Redis;
  /** O log da API, com as opções do main, no nível mais baixo. */
  const logged: string[] = [];

  beforeAll(async () => {
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        logged.push(chunk.toString('utf8'));
        done();
      },
    });
    const params = buildLoggerParams({ appEnv: 'test', level: 'trace' });
    app = await createTestApp({
      override: (builder) =>
        builder
          .overrideProvider(GIFT_CLOCK)
          .useValue({ now: () => now })
          .overrideProvider(PARAMS_PROVIDER_TOKEN)
          .useValue({ ...params, pinoHttp: [params.pinoHttp, stream] }),
    });
    app.useLogger(app.get(Logger));
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
    redis = app.get<Redis>(REDIS_CLIENT);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    now = NOW;
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());

  async function published() {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    const slug = `codigo-${randomUUID().slice(0, 8)}`;
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        slug,
        status: 'published',
        publishedAt: ago(HOUR),
        publicationSource: 'courtesy',
        eventDate: new Date('2027-05-15T00:00:00Z'),
        endDate: new Date('2027-08-15T00:00:00Z'),
        timezone: 'America/Sao_Paulo',
      },
    });
    await db.section.updateMany({ where: { weddingId, type: 'gifts' }, data: { enabled: true } });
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
    return { weddingId, slug, ana, item, fund };
  }

  async function key(
    weddingId: string,
    plaintext = OLD_KEY,
    data: object = {},
    holderName = 'Ana Beatriz Moreira',
  ) {
    const keyEncrypted = await app.get<FieldCipher>(FIELD_CIPHER).encrypt({
      plaintext,
      context: { table: 'pix_keys', column: 'key_encrypted', weddingId },
    });
    return db.pixKey.create({
      data: {
        weddingId,
        keyType: 'email',
        kind: 'first',
        keyEncrypted,
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'ana***@gmail.com',
        holderName,
        city: 'Campinas',
        status: 'active',
        confirmedAt: ago(HOUR),
        activeFrom: ago(HOUR),
        ...data,
      },
    });
  }

  const code = (slug: string, giftId: string, query: object = {}, from = ip()) =>
    http()
      .get(`/v1/sites/${slug}/gifts/${giftId}/pix-code`)
      .query(query)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', from);

  async function until(check: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('A condição não chegou.');
  }

  it('RN05, RN07 e RN17 - o item sai com o valor dele, o titular, o copia e cola com a chave e o QR; o pedido de outro valor não vale', async () => {
    const { weddingId, slug, item } = await published();
    await key(weddingId);

    const response = await code(slug, item.id, { amountCents: '100' }).expect(200);

    expect(response.body).toEqual({
      amountCents: 45_000,
      holderName: 'Ana Beatriz Moreira',
      copyPaste: expect.stringContaining('5406450.00'),
      qrSvg: expect.stringMatching(/^<svg/),
    });
    expect(parseBrCode({ payload: response.body.copyPaste as string })).toEqual({
      result: 'static',
      key: OLD_KEY,
      holderName: 'Ana Beatriz Moreira',
      city: 'Campinas',
    });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(response.headers.vary).toContain('Origin');
    expect(response.headers['access-control-allow-origin']).toBe(SITE_ORIGIN);
  });

  it('RN06 - na cota, o valor pedido de R$ 1 a R$ 20.000; fora disso, 400 no campo e nenhum código', async () => {
    const { weddingId, slug, fund } = await published();
    await key(weddingId);

    const ok = await code(slug, fund.id, { amountCents: '15050' }).expect(200);
    expect(ok.body).toMatchObject({ amountCents: 15_050 });
    expect(ok.body.copyPaste).toContain('5406150.50');
    for (const [query, expected] of [
      [{}, 'IS_NOT_EMPTY'],
      [{ amountCents: '50' }, 'MIN'],
      [{ amountCents: '2000001' }, 'MAX'],
      [{ amountCents: '150,50' }, 'IS_INT'],
    ] as const) {
      const refused = await code(slug, fund.id, query).expect(400);
      expect(refused.body.errors).toEqual([
        expect.objectContaining({ path: 'amountCents', code: expected }),
      ]);
      expect(JSON.stringify(refused.body)).not.toContain(OLD_KEY);
    }
  });

  it('RN07 e RN10 - a carência usa a chave antiga; vencida a hora, a nova, com o titular dela', async () => {
    const { weddingId, slug, item } = await published();
    await key(weddingId);
    await key(
      weddingId,
      NEW_KEY,
      { kind: 'change', status: 'pending_activation', activeFrom: ahead(HOUR) },
      'Marcos Rocha',
    );

    const before = await code(slug, item.id).expect(200);
    now = ahead(HOUR);
    const after = await code(slug, item.id).expect(200);

    expect(parseBrCode({ payload: before.body.copyPaste as string })).toMatchObject({
      key: OLD_KEY,
    });
    expect(after.body.holderName).toBe('Marcos Rocha');
    expect(parseBrCode({ payload: after.body.copyPaste as string })).toMatchObject({
      key: NEW_KEY,
    });
  });

  it.each([
    [
      'rascunho',
      { status: 'draft' as const, publishedAt: null, publicationSource: null, endDate: null },
    ],
    ['bloqueado', { blockedAt: NOW }],
    ['expirado', { status: 'expired' as const }],
    ['com a exclusão agendada', { deletionScheduledFor: ahead(7 * 24 * HOUR) }],
  ])('RN07 - %s: SITE_NOT_FOUND, como o endereço que não existe', async (_, data) => {
    const { weddingId, slug, item } = await published();
    await key(weddingId);
    await db.wedding.update({ where: { id: weddingId }, data });

    const refused = await code(slug, item.id).expect(404);
    const unknown = await code('nao-existe-nunca', item.id).expect(404);
    const broken = await code('ab%00cd', item.id).expect(404);

    expect(refused.body).toEqual(unknown.body);
    expect(broken.body).toEqual(unknown.body);
    expect(refused.body.error).toBe('SITE_NOT_FOUND');
    expect(refused.headers['cache-control']).toBe('private, no-store');
  });

  it('RN07 - presente encerrado, na lixeira, de outro casamento ou com a seção desligada: GIFT_NOT_FOUND; sem chave em vigor, PIX_KEY_UNAVAILABLE', async () => {
    const { weddingId, slug, item, fund } = await published();
    const other = await published();
    expect((await code(slug, item.id).expect(409)).body.error).toBe('PIX_KEY_UNAVAILABLE');
    await key(weddingId, OLD_KEY, {
      status: 'pending_confirmation',
      confirmedAt: null,
      activeFrom: null,
      confirmTokenHash: `hash-${randomUUID()}`,
      confirmExpiresAt: ahead(HOUR),
    });
    await code(slug, item.id).expect(409);
    await db.pixKey.deleteMany({ where: { weddingId } });
    await key(weddingId);

    await db.gift.update({ where: { id: item.id }, data: { closedAt: NOW } });
    await db.gift.update({ where: { id: fund.id }, data: { deletedAt: NOW } });
    for (const id of [item.id, fund.id, other.item.id, randomUUID(), 'abc']) {
      const missing = await code(slug, id).expect(404);
      expect(missing.body.error).toBe('GIFT_NOT_FOUND');
      expect(missing.headers['cache-control']).toBe('private, no-store');
      expect(missing.headers['x-robots-tag']).toBe('noindex, nofollow');
    }
    await db.gift.update({ where: { id: item.id }, data: { closedAt: null } });
    await db.section.updateMany({ where: { weddingId, type: 'gifts' }, data: { enabled: false } });
    expect((await code(slug, item.id).expect(404)).body.error).toBe('GIFT_NOT_FOUND');
  });

  it('RN09 - o código não grava acesso nenhum', async () => {
    const { weddingId, slug, item } = await published();
    await key(weddingId);
    const access = jest.spyOn(app.get<AccessIpLogWriter>(ACCESS_IP_LOG_WRITER), 'record');

    await code(slug, item.id).expect(200);

    expect(access).not.toHaveBeenCalled();
  });

  it('RN09 - gerar o código não leva a chave, o titular nem o copia e cola ao log', async () => {
    const { weddingId, slug, item } = await published();
    await key(weddingId);
    logged.length = 0;

    const { body } = await code(slug, item.id).expect(200);

    const text = logged.join('');
    // A prova só vale se o pedido passou pelo log.
    expect(text).toContain('/v1/sites/:slug/gifts/:giftId/pix-code');
    expect(body.copyPaste).toContain(OLD_KEY);
    for (const value of [OLD_KEY, 'Ana Beatriz Moreira', body.copyPaste as string])
      expect(text).not.toContain(value);
  });

  it('decisões 452 e 453 - sem IP válido no X-Forwarded-For, o limite do código conta pelo endereço do socket', async () => {
    const { weddingId, slug, item } = await published();
    await key(weddingId);
    const storage = app.get<ThrottlerStorage>(getStorageToken(), { strict: false });
    const increment = jest.spyOn(storage, 'increment');

    await code(slug, item.id, {}, 'not-an-ip');

    expect(
      increment.mock.calls.map(([counted]) => counted).filter((k) => k.startsWith('pix_code:')),
    ).toEqual([expect.stringMatching(/^pix_code:(127\.0\.0\.1|0:0:0:0::\/64)$/)]);
  });

  it('RN08 - o 31º pedido do mesmo IP no minuto, contando os 404, dá 429, também com o cookie de um grupo', async () => {
    const { weddingId, slug, item } = await published();
    await key(weddingId);
    const from = ip();
    for (let attempt = 0; attempt < 15; attempt++) {
      await code(slug, item.id, {}, from).expect(200);
      await code('nao-existe-nunca', item.id, {}, from).expect(404);
    }

    const refused = await code(slug, item.id, {}, from)
      .set('Cookie', `kore_party_${weddingId}=qualquer`)
      .expect(429);

    expect(refused.body.error).toBe('RATE_LIMITED');
    await code(slug, item.id).expect(200);
  });

  it('RN08 - no IPv6, o limite é da rede /64: trocar de endereço dentro dela não zera a conta', async () => {
    const { weddingId, slug, item } = await published();
    await key(weddingId);
    const network = `2001:db8:${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}`;
    for (let host = 1; host <= 30; host++)
      await code(slug, item.id, {}, `${network}::${host}`).expect(200);

    await code(slug, item.id, {}, `${network}::ffff`).expect(429);
  });

  describe('Volume por casamento (RN08)', () => {
    const counterKey = (weddingId: string) =>
      `kore:${process.env.APP_ENV}:pix_code:${weddingId}:${TODAY}`;
    const alerts = (weddingId: string) =>
      db.alert.findMany({ where: { weddingId, type: 'pix_code_flood' } });

    it('RN08 - o 300º código do dia não alerta; o seguinte abre um alerta só, e os códigos continuam saindo', async () => {
      const { weddingId, slug, item } = await published();
      await key(weddingId);
      await redis.set(counterKey(weddingId), '299', 'EX', 600);

      await code(slug, item.id).expect(200);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await alerts(weddingId)).toEqual([]);
      await code(slug, item.id).expect(200);
      await code(slug, item.id).expect(200);
      await until(async () => (await alerts(weddingId)).length === 1);

      expect(await alerts(weddingId)).toEqual([
        expect.objectContaining({
          status: 'open',
          entityType: 'wedding',
          entityId: weddingId,
          data: {
            codes: 301,
            day: TODAY,
          },
        }),
      ]);
      expect(JSON.stringify(await alerts(weddingId))).not.toContain(OLD_KEY);
      // O alerta é só do Admin.
      for (const role of ['admin', 'support'] as const) {
        const staff = await staffUser({ app, role });
        const list = await http().get('/v1/admin/alerts').set('Cookie', staff.cookie).expect(200);
        expect(
          (list.body.items as { weddingId: string }[]).filter((row) => row.weddingId === weddingId),
        ).toHaveLength(role === 'admin' ? 1 : 0);
      }
      // Resolvido, os códigos seguintes do mesmo dia não abrem outro.
      await db.alert.updateMany({
        where: { weddingId },
        data: { status: 'resolved', resolvedAt: NOW },
      });
      await code(slug, item.id).expect(200);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await alerts(weddingId)).toHaveLength(1);
    });

    it('RN08 - o pedido recusado não conta, e com o Redis fora o código sai igual', async () => {
      const { weddingId, slug, item } = await published();
      await code(slug, item.id).expect(409);
      expect(await redis.get(counterKey(weddingId))).toBeNull();
      await key(weddingId);
      jest.spyOn(redis, 'multi').mockImplementation(() => {
        throw new Error('redis fora');
      });

      await code(slug, item.id).expect(200);
    });
  });
});
