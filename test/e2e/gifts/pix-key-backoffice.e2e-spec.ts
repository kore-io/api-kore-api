import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ActivatePixKeys } from '@/modules/referral/application/activate-pix-keys.use-case';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { messageText, waitForInbox } from '../support/harness/mailpit';
import { openSession, signedInUser } from '../support/harness/sessions';
import { randomCpf } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const HOUR = 60 * 60_000;
/** Um titular que não é ninguém do casamento, para ver se ele vaza. */
const HOLDER = 'Beatriz Titular da Conta';
const ago = (ms: number) => new Date(Date.now() - ms);

const randomEmail = (prefix: string) => `${prefix}.${randomUUID().slice(0, 8)}@gmail.com`;
const emailKey = (key = randomEmail('ana')) => ({
  keyType: 'email',
  key,
  holderName: HOLDER,
  city: 'Campinas',
});

const SUBJECT = { first: 'Confirme a chave Pix dos presentes' };

/**
 * A chave Pix do casal no Backoffice e o alerta de mesma chave quando é a de um
 * indicador que passa a valer (Chave Pix do casal RN12, RN13 e RN16;
 * Backoffice - acesso RN06 e RN12; Repasse RN03; decisões 255, 375 e 379).
 */
describe('Chave Pix do casal: Backoffice e mesma chave num indicador (banco real)', () => {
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
  const post = (url: string, cookie: string, body: object = {}) =>
    http().post(url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);

  async function couple() {
    const ana = await signedInUser({ app });
    const marcos = await signedInUser({ app, name: 'Marcos Rocha' });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.membership.updateMany({
      where: { weddingId },
      data: { createdAt: ago(10 * 24 * HOUR) },
    });
    await db.membership.create({
      data: { weddingId, userId: marcos.userId, role: 'owner', createdAt: ago(9 * 24 * HOUR) },
    });
    return { weddingId, ana, marcos };
  }
  type Couple = Awaited<ReturnType<typeof couple>>;

  const base = (weddingId: string) => `/v1/weddings/${weddingId}/pix-key`;
  const ask = async (c: Couple, body: object) =>
    (await post(base(c.weddingId), c.ana.cookie, body).expect(201)).body as { id: string };
  async function confirm(c: Couple, subject: string) {
    const [latest] = await waitForInbox({ to: c.ana.email, subject });
    const text = await messageText({ id: latest.ID });
    const token = /chave-pix\/confirmar#w=[\w-]+&t=([\w-]+)/.exec(text)![1];
    await post(`${base(c.weddingId)}/confirm`, c.ana.cookie, { token }).expect(200);
  }
  async function withKey(c: Couple, key = randomEmail('ana')) {
    await ask(c, emailKey(key));
    await confirm(c, SUBJECT.first);
    return key;
  }

  /** Uma pessoa indicadora com CPF e a chave Pix confirmada. */
  async function referrer() {
    const seeded = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const { id } = await db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
    const { email } = await db.user.findUniqueOrThrow({ where: { id: seeded.userId } });
    const cookie = await openSession({ app, userId: seeded.userId });
    await http()
      .put('/v1/me/referrer/tax-id')
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send({ taxIdType: 'cpf', taxId: randomCpf() })
      .expect(200);
    return { referrerId: id, email, cookie };
  }
  async function referrerKey(
    person: Awaited<ReturnType<typeof referrer>>,
    key: string,
    subject = 'Confirme sua chave Pix',
  ) {
    await post('/v1/me/referrer/pix-keys', person.cookie, { keyType: 'email', key }).expect(201);
    const [latest] = await waitForInbox({ to: person.email, subject });
    const text = await messageText({ id: latest.ID });
    const token = decodeURIComponent(/confirmar\?token=([\w%-]+)/.exec(text)![1]);
    await post('/v1/me/referrer/pix-keys/confirm', person.cookie, { token }).expect(200);
  }
  const sharedAlerts = (weddingId: string) =>
    db.alert.findMany({ where: { weddingId, type: 'pix_key_shared' } });

  describe('A mesma chave num indicador que passa a valer (RN13)', () => {
    it('RN13 - a primeira chave do indicador abre um alerta no casamento, sem a chave e sem o hash; um só em aberto', async () => {
      const c = await couple();
      const key = await withKey(c);
      const other = await couple();
      await withKey(other);
      const [juliana, second] = [await referrer(), await referrer()];

      await referrerKey(juliana, key);
      await referrerKey(second, key);

      const alerts = await sharedAlerts(c.weddingId);
      expect(alerts).toEqual([
        expect.objectContaining({
          status: 'open',
          entityType: 'wedding',
          entityId: c.weddingId,
          data: { source: 'referrer', referrerId: juliana.referrerId },
        }),
      ]);
      expect(JSON.stringify(alerts[0].data)).not.toContain(key.split('@')[0]);
      // A chave dos dois vale normalmente, e o casamento de outra chave fica como está.
      expect(
        await db.referrerPixKey.count({
          where: { referrerId: juliana.referrerId, status: 'active' },
        }),
      ).toBe(1);
      expect(await sharedAlerts(other.weddingId)).toEqual([]);
    });

    it('RN13 e Repasse RN03 - a troca do indicador só alerta quando passa a valer', async () => {
      const c = await couple();
      const key = await withKey(c);
      const juliana = await referrer();
      await referrerKey(juliana, randomEmail('juliana'));
      await referrerKey(juliana, key, 'Confirme a troca da chave Pix');

      expect(await sharedAlerts(c.weddingId)).toEqual([]);
      await worker.get(ActivatePixKeys).execute({
        now: new Date(Date.now() + 49 * HOUR),
        referrerId: juliana.referrerId,
      });

      expect((await sharedAlerts(c.weddingId)).map((alert) => alert.data)).toEqual([
        { source: 'referrer', referrerId: juliana.referrerId },
      ]);
    });
  });
});
