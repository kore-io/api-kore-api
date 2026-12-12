import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { Client } from 'pg';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { seedEmailChange } from '../support/factories/email-changes';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const HOUR_MS = 3_600_000;
const SUBJECT = 'Confira um texto do site de vocês';
const CPF_TEXT = 'Pix: 123.456.789-09';

/**
 * A ponte entre o Agradecimento e a Conta (Agradecimento RN11; Conta RN03 e RN09;
 * decisões 484(6), (8), (16) e (17)): a cópia ao e-mail antigo, o congelamento
 * por campo e o aviso na Pergunta de música, com banco real.
 */
describe('Aviso de chave Pix no texto e a Conta (Agradecimento RN11; Conta RN03 e RN09)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  let owner: Client;

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
    owner = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await owner.connect();
  });

  afterAll(async () => {
    await owner?.end();
    await worker?.close();
    await app?.close();
  });

  const send = (method: 'post' | 'put' | 'patch', url: string, cookie: string, body: object) =>
    request(app.getHttpServer())
      [method](url)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send(body);
  const site = (weddingId: string) => `/v1/weddings/${weddingId}/site`;
  const song = (cookie: string, weddingId: string, body: object) =>
    send('put', `${site(weddingId)}/song-question`, cookie, {
      enabled: true,
      text: CPF_TEXT,
      ...body,
    });
  const story = (cookie: string, weddingId: string, body: object) =>
    send('put', `${site(weddingId)}/sections/story`, cookie, {
      enabled: true,
      title: 'Nossa história',
      content: { text: CPF_TEXT, imageIds: [] },
      ...body,
    });
  const thankYou = (cookie: string, weddingId: string, body: object) =>
    send('patch', site(weddingId), cookie, { thankYouMessage: CPF_TEXT, ...body });
  const logs = (weddingId: string) =>
    db.applicationLog.findMany({ where: { weddingId, action: 'site.pix_like_text_confirmed' } });
  const notices = (weddingId: string) =>
    db.pixKeyNotice.findMany({ where: { weddingId, kind: 'pix_like_text' } });

  /** Ana e Marcos donos, Juliana (cerimonialista) colaboradora. */
  async function couple() {
    const ana = await signedInUser({ app, name: 'Ana Beatriz' });
    const marcos = await signedInUser({ app, name: 'Marcos' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    await db.membership.create({ data: { weddingId, userId: marcos.userId, role: 'owner' } });
    return { ana, marcos, juliana, weddingId };
  }

  /** A troca e a trava das 48 h (já passada) de quem vai salvar. */
  async function changedEmail({
    userId,
    ...change
  }: {
    userId: string;
    expiresIn?: number;
    canceledAt?: Date | null;
    daysAgo?: number;
  }) {
    const { oldEmail, changedAt } = await seedEmailChange({ owner, userId, ...change });
    await db.user.update({ where: { id: userId }, data: { accessEmailChangedAt: changedAt } });
    return oldEmail;
  }

  describe('RN11 - a cópia ao e-mail antigo na janela do Cancelar', () => {
    it('RN11 - o aviso vai também ao endereço antigo, sem nome, seção nem botão', async () => {
      const { ana, marcos, weddingId } = await couple();
      const oldEmail = await changedEmail({ userId: ana.userId });

      await thankYou(ana.cookie, weddingId, { pixKeyWarningConfirmed: true }).expect(200);

      expect((await notices(weddingId)).map((notice) => notice.recipientUserId).sort()).toEqual(
        [ana.userId, marcos.userId].sort(),
      );
      const [copy] = await waitForInbox({ to: oldEmail, subject: SUBJECT });
      const text = await messageText({ id: copy.ID });
      expect(text).toContain('Olá!');
      expect(text).toContain('O site de um casamento ligado a este endereço');
      expect(text).toContain('este era o endereço da sua conta no Kore');
      expect(text).not.toContain('Ana');
      expect(text).not.toContain('Agradecimento');
      expect(text).not.toContain('http');
      await waitForInbox({ to: marcos.email, subject: SUBJECT });
      expect(await inbox({ to: ana.email })).toHaveLength(0);
    });

    it('RN11 - quem salva sendo a cerimonialista, a cópia vai ao antigo dela', async () => {
      const { ana, marcos, juliana, weddingId } = await couple();
      const oldEmail = await changedEmail({ userId: juliana.userId });

      await story(juliana.cookie, weddingId, { pixKeyWarningConfirmed: true }).expect(200);

      expect((await notices(weddingId)).map((notice) => notice.recipientUserId).sort()).toEqual(
        [ana.userId, marcos.userId, juliana.userId].sort(),
      );
      await waitForInbox({ to: oldEmail, subject: SUBJECT });
    });

    it.each([
      ['vencido', { expiresIn: -HOUR_MS }],
      ['usado', { canceledAt: new Date() }],
    ])('RN11 - com o Cancelar %s, não há cópia', async (_, change) => {
      const { ana, marcos, weddingId } = await couple();
      await changedEmail({ userId: ana.userId, ...change });

      await thankYou(ana.cookie, weddingId, { pixKeyWarningConfirmed: true }).expect(200);

      expect((await notices(weddingId)).map((notice) => notice.recipientUserId)).toEqual([
        marcos.userId,
      ]);
    });

    it('RN11 - com duas trocas abertas, a cópia vai ao endereço original (o mais antigo)', async () => {
      const { ana, weddingId } = await couple();
      // A mais nova entra primeiro, para a ordem não vir da inserção.
      const later = await changedEmail({ userId: ana.userId, daysAgo: 1 });
      const original = await changedEmail({ userId: ana.userId, daysAgo: 5 });

      await thankYou(ana.cookie, weddingId, { pixKeyWarningConfirmed: true }).expect(200);

      await waitForInbox({ to: original, subject: SUBJECT });
      expect(await inbox({ to: later })).toHaveLength(0);
    });

    it('RN11 - a troca de outra pessoa do casamento não gera cópia', async () => {
      const { ana, marcos, weddingId } = await couple();
      await changedEmail({ userId: marcos.userId });

      await thankYou(ana.cookie, weddingId, { pixKeyWarningConfirmed: true }).expect(200);

      expect(await notices(weddingId)).toHaveLength(1);
    });
  });

  describe('RN11 - a Pergunta de música (484(16))', () => {
    it('RN11 - confirmada, grava o campo no log e avisa o outro dono', async () => {
      const { ana, marcos, weddingId } = await couple();

      await song(ana.cookie, weddingId, { pixKeyWarningConfirmed: true }).expect(200);

      const [log] = await logs(weddingId);
      expect(log).toMatchObject({ actorUserId: ana.userId, data: { fields: ['song_question'] } });
      expect(JSON.stringify(log.data)).not.toContain('123');
      expect((await notices(weddingId)).map((notice) => notice.recipientUserId)).toEqual([
        marcos.userId,
      ]);
      const [mail] = await waitForInbox({ to: marcos.email, subject: SUBJECT });
      expect(await messageText({ id: mail.ID })).toContain('Pergunta de música');
    });

    it('RN11 - sem o sinal, ou com o texto padrão, não há log nem aviso', async () => {
      const { ana, weddingId } = await couple();

      await song(ana.cookie, weddingId, {}).expect(200);
      await song(ana.cookie, weddingId, { pixKeyWarningConfirmed: false }).expect(200);
      await song(ana.cookie, weddingId, { text: null, pixKeyWarningConfirmed: true }).expect(200);

      expect(await logs(weddingId)).toHaveLength(0);
      expect(await notices(weddingId)).toHaveLength(0);
    });

    it('RN11 - nas 48 h, confirmar é 409 e o texto não muda', async () => {
      const { ana, weddingId } = await couple();
      await db.user.update({
        where: { id: ana.userId },
        data: { accessEmailChangedAt: new Date(Date.now() - HOUR_MS) },
      });

      const refused = await song(ana.cookie, weddingId, { pixKeyWarningConfirmed: true });

      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe('RECENT_ACCESS_CHANGE');
      const row = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
      expect(row.songQuestionText).toBeNull();
      await song(ana.cookie, weddingId, {}).expect(200);
    });

    it('RN11 - o agradecimento apagado com o sinal não grava log nem avisa', async () => {
      const { ana, weddingId } = await couple();

      await thankYou(ana.cookie, weddingId, {
        thankYouMessage: null,
        pixKeyWarningConfirmed: true,
      }).expect(200);

      expect(await logs(weddingId)).toHaveLength(0);
      expect(await notices(weddingId)).toHaveLength(0);
    });
  });

  describe('RN09 - o congelamento por campo nos 7 dias da exclusão', () => {
    const routes = [
      ['PATCH …/site', thankYou],
      ['PUT …/sections/{type}', story],
      ['PUT …/song-question', song],
    ] as const;

    it.each(routes)(
      'RN09 - %s: com o aviso confirmado é 409; sem o campo, salva',
      async (_, save) => {
        const { ana, weddingId } = await couple();
        const asked = await send('post', '/v1/me/deletion', ana.cookie, {
          email: ana.email,
        }).expect(200);

        const refused = await save(ana.cookie, weddingId, { pixKeyWarningConfirmed: true });

        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({
          error: 'ACCOUNT_DELETION_SCHEDULED',
          accessEndsAt: asked.body.accessEndsAt,
        });
        expect(await logs(weddingId)).toHaveLength(0);
        await save(ana.cookie, weddingId, {}).expect(200);
        await save(ana.cookie, weddingId, { pixKeyWarningConfirmed: false }).expect(200);

        await send('post', '/v1/me/deletion/cancel', ana.cookie, {}).expect(204);
        await save(ana.cookie, weddingId, { pixKeyWarningConfirmed: true }).expect(200);
      },
    );

    it('RN09 (484(8)) - o OpenAPI marca as três rotas com o campo, e só elas', () => {
      const spec = JSON.parse(readFileSync('openapi.json', 'utf8')) as {
        paths: Record<string, Record<string, Record<string, unknown>>>;
      };
      const byField = Object.entries(spec.paths).flatMap(([path, operations]) =>
        Object.entries(operations)
          .filter(([, operation]) => {
            const rule = operation['x-frozen-during-account-deletion'];
            return typeof rule === 'object' && rule !== null;
          })
          .map(([method, operation]) => [
            `${method.toUpperCase()} ${path}`,
            operation['x-frozen-during-account-deletion'],
          ]),
      );
      const rule = { field: 'pixKeyWarningConfirmed' };
      expect(Object.fromEntries(byField)).toEqual({
        'PATCH /v1/weddings/{weddingId}/site': rule,
        'PUT /v1/weddings/{weddingId}/site/sections/{type}': rule,
        'PUT /v1/weddings/{weddingId}/site/song-question': rule,
      });
    });
  });
});
