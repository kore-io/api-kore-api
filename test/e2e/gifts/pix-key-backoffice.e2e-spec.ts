import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ActivatePixKeys } from '@/modules/referral/application/activate-pix-keys.use-case';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { messageText, waitForInbox } from '../support/harness/mailpit';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';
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

const SUBJECT = {
  first: 'Confirme a chave Pix dos presentes',
  change: 'Confirme a troca da chave Pix',
};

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
  const get = (url: string, cookie: string) => http().get(url).set('Cookie', cookie);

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

  /** O Detalhe do casamento › Geral, pelo papel. */
  async function general(role: 'admin' | 'support', weddingId: string) {
    const staff = await staffUser({ app, role });
    const response = await get(`/v1/admin/weddings/${weddingId}`, staff.cookie).expect(200);
    return response.body.general as {
      pixKey: {
        current: { keyMasked: string; holderName: string } | null;
        history: { keyMasked: string; status: string; previousKeyMasked: string | null }[];
      } | null;
      pixKeyChangeInProgressUntil: string | null;
    };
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
    const [latest] = await waitForInbox({ to: person.email!, subject });
    const text = await messageText({ id: latest.ID });
    const token = decodeURIComponent(/confirmar\?token=([\w%-]+)/.exec(text)![1]);
    await post('/v1/me/referrer/pix-keys/confirm', person.cookie, { token }).expect(200);
  }
  const sharedAlerts = (weddingId: string) =>
    db.alert.findMany({ where: { weddingId, type: 'pix_key_shared' } });

  describe('Detalhe do casamento › Geral (RN12)', () => {
    it('RN12, RN15 e RN16 - o Admin vê a chave mascarada e o histórico; o suporte, só a data da troca', async () => {
      const c = await couple();
      const first = await withKey(c);
      const next = randomEmail('nova');
      await ask(c, emailKey(next));
      await confirm(c, SUBJECT.change);

      const asAdmin = await general('admin', c.weddingId);
      const asSupport = await general('support', c.weddingId);

      expect(asAdmin.pixKey?.current).toMatchObject({
        keyMasked: 'ana***@gmail.com',
        holderName: HOLDER,
      });
      expect(asAdmin.pixKey?.history).toEqual([
        expect.objectContaining({
          keyMasked: 'nov***@gmail.com',
          previousKeyMasked: 'ana***@gmail.com',
          status: 'pending_activation',
        }),
        expect.objectContaining({ keyMasked: 'ana***@gmail.com', status: 'active' }),
      ]);
      // A chave inteira não sai em nenhuma leitura.
      for (const secret of [first, next]) expect(JSON.stringify(asAdmin)).not.toContain(secret);
      expect(asSupport.pixKey).toBeNull();
      for (const secret of ['***@gmail.com', HOLDER])
        expect(JSON.stringify(asSupport)).not.toContain(secret);
      const until = asAdmin.pixKeyChangeInProgressUntil!;
      expect(new Date(until).getTime()).toBeGreaterThan(Date.now() + 47 * HOUR);
      expect(asSupport.pixKeyChangeInProgressUntil).toBe(until);
    });

    it('RN12 - sem chave, o Admin vê a seção vazia; um cadastro esperando o link não é troca em andamento', async () => {
      const c = await couple();

      expect(await general('admin', c.weddingId)).toMatchObject({
        pixKey: { current: null, history: [] },
        pixKeyChangeInProgressUntil: null,
      });
      await ask(c, emailKey());
      expect((await general('support', c.weddingId)).pixKeyChangeInProgressUntil).toBeNull();
    });

    it('RN12 e RN18 - o alerta e as linhas pix_key.* do log são só do Admin', async () => {
      const c = await couple();
      await withKey(c);
      const { id } = await ask(c, emailKey(randomEmail('nova')));
      // A outra pessoa cancela no app: abre o alerta (RN13).
      await http()
        .delete(`${base(c.weddingId)}/${id}`)
        .set('Cookie', c.marcos.cookie)
        .set('Origin', APP_ORIGIN)
        .expect(204);
      const read = async (role: 'admin' | 'support') => {
        const staff = await staffUser({ app, role });
        const alerts = await get('/v1/admin/alerts', staff.cookie).expect(200);
        const log = await get(`/v1/admin/weddings/${c.weddingId}?tab=log`, staff.cookie).expect(
          200,
        );
        const global = await get(`/v1/admin/logs?weddingId=${c.weddingId}`, staff.cookie).expect(
          200,
        );
        return {
          alerts: (alerts.body.items as { weddingId: string; type: string }[])
            .filter((item) => item.weddingId === c.weddingId)
            .map((item) => item.type),
          actions: [
            ...(log.body.log.items as { action: string }[]),
            ...(global.body.items as { action: string }[]),
          ].filter((item) => item.action.startsWith('pix_key.')),
        };
      };

      const asAdmin = await read('admin');
      const asSupport = await read('support');

      expect(asAdmin.alerts).toEqual(['pix_key_change_canceled']);
      expect(asAdmin.actions.length).toBeGreaterThan(0);
      expect(asSupport).toEqual({ alerts: [], actions: [] });
    });
  });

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

    it('RN13 - a chave que não está em vigor no casamento (substituída ou cancelada) não alerta', async () => {
      const c = await couple();
      const before = await withKey(c);
      const canceled = randomEmail('nova');
      const { id } = await ask(c, emailKey(canceled));
      await http()
        .delete(`${base(c.weddingId)}/${id}`)
        .set('Cookie', c.ana.cookie)
        .set('Origin', APP_ORIGIN)
        .expect(204);
      await db.pixKey.updateMany({
        where: { weddingId: c.weddingId, status: 'active' },
        data: { status: 'replaced', replacedAt: new Date() },
      });

      for (const key of [before, canceled]) await referrerKey(await referrer(), key);

      expect(await sharedAlerts(c.weddingId)).toEqual([]);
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
