import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { ActivateWeddingPixKeys } from '@/modules/gifts/application/pix-key/activate-pix-keys.use-case';
import { ActivatePixKeys } from '@/modules/referral/application/activate-pix-keys.use-case';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  USER_ACCOUNTS,
  type UserAccounts,
} from '@/modules/access/application/ports/user-accounts.port';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, loginEmailCodes, messageText, waitForInbox } from '../support/harness/mailpit';
import { randomCpf } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';

const ORIGIN = 'http://localhost:5173';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);
const ip = () => `198.51.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const newAddress = () => `ana.nova.${randomUUID()}@gmail.com`;

const SUBJECT = {
  code: 'Seu código para trocar o e-mail no Kore',
  inUse: 'Alguém tentou usar seu e-mail no Kore',
  changed: 'O e-mail da sua conta no Kore foi trocado',
  invitationRevoked: 'Um convite que você enviou foi cancelado',
  firstConfirm: 'Confirme a chave Pix dos presentes',
  deferredFirst: 'A chave Pix dos presentes foi cadastrada',
  referrerConfirm: 'Confirme sua chave Pix',
  referrerChange: 'Confirme a troca da chave Pix',
  holderConfirm: 'Confirme a mudança na chave Pix',
};

/**
 * Trocar o próprio e-mail, o Cancelar pelo endereço antigo e a variante do
 * suporte pela pessoa indicadora (Conta RN01 a RN07; decisões 470, 475 e 484).
 */
describe('Conta: trocar o e-mail (Conta RN01 a RN07; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  /** O dono das tabelas: só para envelhecer as linhas, que ninguém mais grava. */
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

  const http = () => request(app.getHttpServer());
  const send = (method: 'post' | 'put', url: string, cookie: string | null, body: object) => {
    const call = http()[method](url).set('Origin', ORIGIN).set('X-Forwarded-For', ip());
    return (cookie ? call.set('Cookie', cookie) : call).send(body);
  };
  const ask = (cookie: string, email: string) =>
    send('post', '/v1/me/email-change', cookie, { email });
  const confirm = (cookie: string, code: string) =>
    send('post', '/v1/me/email-change/confirm', cookie, { code });
  const cancel = (token: string, from = ip()) =>
    http()
      .post('/v1/email-change-cancellations')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', from)
      .send({ token });
  const me = (cookie: string) => http().get('/v1/me').set('Cookie', cookie);

  async function textOf(to: string, subject: string) {
    const [latest] = await waitForInbox({ to, subject });
    return messageText({ id: latest.ID });
  }
  async function codeFor(email: string) {
    const match = /(\d{3}) (\d{3})/.exec(await textOf(email, SUBJECT.code))!;
    return `${match[1]}${match[2]}`;
  }
  async function cancelTokenFor(oldEmail: string) {
    const text = await textOf(oldEmail, SUBJECT.changed);
    return /\/cancelar-troca-email#t=([\w-]+)/.exec(text)![1];
  }
  /** Pede, lê o código no endereço novo e confirma. */
  async function change(cookie: string, oldEmail: string) {
    const email = newAddress();
    await ask(cookie, email).expect(202);
    await confirm(cookie, await codeFor(email)).expect(200);
    return { email, token: await cancelTokenFor(oldEmail) };
  }
  /** Faz de conta que a troca (e os pedidos de código) aconteceu há `ms`. */
  async function age(userId: string, ms: number) {
    const by = `${ms} milliseconds`;
    await owner.query(
      `UPDATE email_changes SET changed_at = changed_at - $2::interval,
         cancel_expires_at = cancel_expires_at - $2::interval,
         created_at = created_at - $2::interval WHERE user_id = $1`,
      [userId, by],
    );
    await owner.query(
      `UPDATE email_change_requests SET created_at = created_at - $2::interval WHERE user_id = $1`,
      [userId, by],
    );
    await owner.query(
      `UPDATE users SET access_email_changed_at = access_email_changed_at - $2::interval
       WHERE id = $1`,
      [userId, by],
    );
  }
  const emailOf = async (userId: string) =>
    (await db.user.findUniqueOrThrow({ where: { id: userId } })).email!;
  const alertOf = (userId: string, type: 'email_change_canceled' | 'email_change_cancel_blocked') =>
    db.alert.findFirst({ where: { type, entityType: 'user', entityId: userId } });

  /** Ana e Marcos donos há dias, Juliana colaboradora; o contato é o de Ana. */
  async function couple() {
    const ana = await signedInUser({ app });
    const marcos = await signedInUser({ app, name: 'Marcos Rocha' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    await db.membership.updateMany({ where: { weddingId }, data: { createdAt: ago(10 * DAY) } });
    await db.membership.create({
      data: { weddingId, userId: marcos.userId, role: 'owner', createdAt: ago(9 * DAY) },
    });
    await db.wedding.update({ where: { id: weddingId }, data: { contactEmail: ana.email } });
    return { weddingId, ana, marcos, juliana };
  }
  const dashboard = async (cookie: string, weddingId: string) =>
    (await http().get(`/v1/weddings/${weddingId}/dashboard`).set('Cookie', cookie).expect(200))
      .body as { contactEmailChange: { email: string } | null };

  const pixKey = (weddingId: string) => `/v1/weddings/${weddingId}/pix-key`;
  const newPixKey = () => ({
    keyType: 'email',
    key: `chave.${randomUUID().slice(0, 8)}@gmail.com`,
    holderName: 'Ana Beatriz Moreira',
    city: 'Campinas',
  });
  async function confirmPixKey(weddingId: string, cookie: string, email: string) {
    const text = await textOf(email, SUBJECT.firstConfirm);
    const token = /chave-pix\/confirmar#w=[\w-]+&t=([\w-]+)/.exec(text)![1];
    return send('post', `${pixKey(weddingId)}/confirm`, cookie, { token }).expect(200);
  }

  describe('RN02 - o código no endereço novo', () => {
    it('a troca vale só depois do código: a sessão que confirmou fica, as outras e o Google caem, e o endereço antigo recebe o Cancelar', async () => {
      const { ana } = await couple();
      const otherDevice = await openSession({ app, userId: ana.userId });
      await db.authIdentity.create({
        data: { userId: ana.userId, provider: 'google', providerSubject: `g-${randomUUID()}` },
      });
      const email = newAddress();

      const asked = await ask(ana.cookie, email).expect(202);
      expect(asked.body).toEqual({
        expiresAt: expect.any(String),
        resendAvailableAt: expect.any(String),
      });
      expect(await emailOf(ana.userId)).toBe(ana.email);
      const done = await confirm(ana.cookie, await codeFor(email)).expect(200);

      expect(done.body).toEqual({ email });
      expect(await emailOf(ana.userId)).toBe(email);
      await me(otherDevice).expect(401);
      const after = await me(ana.cookie).expect(200);
      expect(after.body.user.email).toBe(email);
      expect(after.body.user.emailChange).toEqual({
        availableAt: expect.any(String),
        cancelableUntil: expect.any(String),
      });
      expect(await db.authIdentity.count({ where: { userId: ana.userId } })).toBe(0);

      const notice = await textOf(ana.email, SUBJECT.changed);
      expect(notice).toContain('/cancelar-troca-email#t=');
      expect(notice).toContain('***@gmail.com');
      expect(notice).not.toContain(email);
      const log = await db.applicationLog.findFirstOrThrow({
        where: { action: 'user.email_changed', entityId: ana.userId },
      });
      expect(JSON.stringify(log)).not.toContain(email);
    });

    it('código errado: 422 com as tentativas que sobram; no 5º o pedido trava e depois vence', async () => {
      const ana = await signedInUser({ app });
      const email = newAddress();
      await ask(ana.cookie, email).expect(202);
      const right = await codeFor(email);
      const wrong = right === '000000' ? '000001' : '000000';

      for (const attemptsLeft of [4, 3, 2, 1]) {
        const refused = await confirm(ana.cookie, wrong).expect(422);
        expect(refused.body).toMatchObject({ error: 'INVALID_CODE', attemptsLeft });
      }
      const locked = await confirm(ana.cookie, wrong).expect(410);
      expect(locked.body).toMatchObject({ error: 'CHALLENGE_LOCKED', newCodeSent: false });
      expect((await confirm(ana.cookie, right).expect(410)).body.error).toBe('CHALLENGE_EXPIRED');
      expect(await emailOf(ana.userId)).toBe(ana.email);
    });

    it('(475, A3) - o endereço de outra conta: a mesma resposta, nenhum código, e o dono é avisado', async () => {
      const ana = await signedInUser({ app });
      const bia = await signedInUser({ app, name: 'Bia Souza' });

      const asked = await ask(ana.cookie, bia.email).expect(202);

      expect(Object.keys(asked.body as object).sort()).toEqual(['expiresAt', 'resendAvailableAt']);
      await waitForInbox({ to: bia.email, subject: SUBJECT.inUse });
      expect(await inbox({ to: bia.email, subject: SUBJECT.code })).toHaveLength(0);
      const refused = await confirm(ana.cookie, '123456').expect(422);
      expect(refused.body).toMatchObject({ error: 'INVALID_CODE', attemptsLeft: 4 });
      expect(await emailOf(ana.userId)).toBe(ana.email);
      // Nem o código certo serviria: o pedido nasce com um hash que nenhum código tem.
      expect(
        await db.emailChangeRequest.findMany({
          where: { userId: ana.userId },
          select: { codeHash: true },
        }),
      ).toEqual([{ codeHash: '-' }]);
    });
  });

  describe('RN01 - quem pode, e quando', () => {
    it('Admin e suporte não trocam o próprio e-mail (403)', async () => {
      for (const role of ['admin', 'support'] as const) {
        const staff = await staffUser({ app, role });
        expect((await ask(staff.cookie, newAddress()).expect(403)).body.error).toBe(
          'EMAIL_CHANGE_NOT_ALLOWED',
        );
        expect((await me(staff.cookie).expect(200)).body.user.emailChange).toBeNull();
      }
    });

    it('pede login recente, endereço diferente e 60 segundos entre dois pedidos', async () => {
      const ana = await signedInUser({ app });
      expect((await ask(ana.cookie, ana.email.toUpperCase()).expect(400)).body.errors).toEqual([
        expect.objectContaining({ path: 'email', code: 'SAME_EMAIL' }),
      ]);
      await ask(ana.cookie, newAddress()).expect(202);
      expect((await ask(ana.cookie, newAddress()).expect(429)).body.error).toBe('TOO_SOON');

      await db.session.updateMany({
        where: { userId: ana.userId },
        data: { authenticatedAt: ago(HOUR) },
      });
      expect((await ask(ana.cookie, newAddress()).expect(403)).body.error).toBe('REAUTH_REQUIRED');
    });

    it('(470(1)) - uma troca a cada 7 dias; no 7º dia pode de novo', async () => {
      const ana = await signedInUser({ app });
      const { email } = await change(ana.cookie, ana.email);
      await age(ana.userId, 6 * DAY);

      const refused = await ask(ana.cookie, newAddress()).expect(409);
      expect(refused.body).toMatchObject({
        error: 'EMAIL_CHANGE_TOO_SOON',
        availableAt: expect.any(String),
      });

      await age(ana.userId, DAY);
      await ask(ana.cookie, newAddress()).expect(202);
      expect(await emailOf(ana.userId)).toBe(email);
    });

    it('(470(1)) - a troca que entrou depois do pedido também conta: o código certo é recusado', async () => {
      const ana = await signedInUser({ app });
      const email = newAddress();
      await ask(ana.cookie, email).expect(202);
      const code = await codeFor(email);
      const changedAgo = (ms: number) =>
        owner.query(
          `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
             changed_at, cancel_expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $6::timestamptz + interval '7 days')`,
          [uuidV7(), ana.userId, newAddress(), ana.email, randomUUID(), ago(ms)],
        );
      await changedAgo(6 * DAY);

      const refused = await confirm(ana.cookie, code).expect(409);
      expect(refused.body).toMatchObject({ error: 'EMAIL_CHANGE_TOO_SOON' });
      expect(await emailOf(ana.userId)).toBe(ana.email);
    });
  });

  describe('RN03 - o Cancelar pelo endereço antigo', () => {
    it('devolve o e-mail, derruba as sessões, desfaz o contato e alerta o Admin; o link só vale uma vez', async () => {
      const { ana, weddingId } = await couple();
      const { token } = await change(ana.cookie, ana.email);
      // Quem tem a conta ligou um Google depois da troca: o Cancelar também o derruba.
      await db.authIdentity.create({
        data: { userId: ana.userId, provider: 'google', providerSubject: randomUUID() },
      });

      const canceled = await cancel(token).expect(200);

      expect(await db.authIdentity.count({ where: { userId: ana.userId } })).toBe(0);
      expect(canceled.body).toEqual({ deletionCanceled: false, pixKeyCanceled: false });
      expect(await emailOf(ana.userId)).toBe(ana.email);
      await me(ana.cookie).expect(401);
      expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).contactEmail).toBe(
        ana.email,
      );
      expect((await alertOf(ana.userId, 'email_change_canceled'))?.data).toMatchObject({
        pixKeysCanceled: 0,
        deletionCanceled: false,
        payoutHeldId: null,
        adminChangeReverted: false,
      });
      const log = await db.applicationLog.findFirstOrThrow({
        where: { action: 'user.email_change_canceled', entityId: ana.userId },
      });
      expect(log.data).toEqual({ reason: 'old_email_link' });
      expect(JSON.stringify(log)).not.toContain(token);
      expect((await cancel(token).expect(409)).body.error).toBe('EMAIL_CHANGE_LINK_USED');
    });

    describe('500(1) - o contato do casamento no endereço cancelado volta ao e-mail recuperado', () => {
      const contactOf = async (id: string) =>
        (await db.wedding.findUniqueOrThrow({ where: { id } })).contactEmail;
      const setContact = (id: string, contactEmail: string) =>
        db.wedding.update({ where: { id }, data: { contactEmail } });
      const repointed = (weddingId: string) =>
        db.applicationLog.findMany({
          where: { action: 'wedding.contact_repointed', weddingId },
          select: { actorUserId: true, data: true },
        });

      it('o que ela recebeu na janela, quando outra pessoa excluiu a conta (496(2))', async () => {
        const { ana, juliana, weddingId } = await couple();
        await setContact(weddingId, juliana.email);
        const { email, token } = await change(ana.cookie, ana.email);
        expect(await contactOf(weddingId)).toBe(juliana.email);
        await db.$queryRaw`SELECT result FROM move_departed_contacts(${juliana.userId}::uuid)`;
        expect(await contactOf(weddingId)).toBe(email);

        await cancel(token).expect(200);

        expect(await contactOf(weddingId)).toBe(ana.email);
        expect(await repointed(weddingId)).toEqual([
          { actorUserId: ana.userId, data: { toUserId: ana.userId } },
        ]);
      });

      it('o que seguiu a troca também volta, com log', async () => {
        const { ana, weddingId } = await couple();
        const { email, token } = await change(ana.cookie, ana.email);
        expect(await contactOf(weddingId)).toBe(email);

        await cancel(token).expect(200);

        expect(await contactOf(weddingId)).toBe(ana.email);
        expect(await repointed(weddingId)).toHaveLength(1);
      });

      it('o que está no e-mail que o Admin pôs depois da troca também volta', async () => {
        const admin = await staffUser({ app, role: 'admin' });
        const { ana, weddingId } = await couple();
        const { token } = await change(ana.cookie, ana.email);
        const byAdmin = newAddress();
        await send('put', `/v1/admin/weddings/${weddingId}/access-email`, admin.cookie, {
          userId: ana.userId,
          newEmail: byAdmin,
          checks: { eventDateAndCity: true, partnerName: true },
          reason: 'Pessoa perdeu o acesso ao e-mail antigo.',
        }).expect(200);
        await setContact(weddingId, byAdmin);

        await cancel(token).expect(200);

        expect(await contactOf(weddingId)).toBe(ana.email);
      });

      it('o endereço cancelado que hoje é o login da outra pessoa dona fica: é dela', async () => {
        const { ana, marcos, weddingId } = await couple();
        const { email, token } = await change(ana.cookie, ana.email);
        // O Admin trocou o de Ana de novo, o endereço ficou livre e Marcos passou a usá-lo.
        await db.user.update({ where: { id: ana.userId }, data: { email: newAddress() } });
        await db.user.update({ where: { id: marcos.userId }, data: { email } });

        await cancel(token).expect(200);

        expect(await contactOf(weddingId)).toBe(email);
        expect(await repointed(weddingId)).toEqual([]);
      });

      it('o que está em outro endereço, ou num casamento de que ela não é dona, não muda', async () => {
        const { ana, marcos, weddingId } = await couple();
        const { weddingId: othersId } = await seedWedding({
          db,
          ownerId: marcos.userId,
          collaboratorIds: [ana.userId],
        });
        const { email, token } = await change(ana.cookie, ana.email);
        await setContact(weddingId, marcos.email);
        await setContact(othersId, email);

        await cancel(token).expect(200);

        expect(await contactOf(weddingId)).toBe(marcos.email);
        expect(await contactOf(othersId)).toBe(email);
        expect(await repointed(weddingId)).toEqual([]);
        expect(await repointed(othersId)).toEqual([]);
      });
    });

    it('usado duas vezes ao mesmo tempo, só uma desfaz', async () => {
      const ana = await signedInUser({ app });
      const { token } = await change(ana.cookie, ana.email);

      const answers = await Promise.all([cancel(token), cancel(token)]);

      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    });

    it('(475, A1) - vencido ou desconhecido: 410; 20 falhas do mesmo IP, 429', async () => {
      const ana = await signedInUser({ app });
      const { email, token } = await change(ana.cookie, ana.email);
      await age(ana.userId, 7 * DAY);

      expect((await cancel(token).expect(410)).body.error).toBe('EMAIL_CHANGE_LINK_EXPIRED');
      const from = ip();
      for (let attempt = 0; attempt < 20; attempt++) await cancel('desconhecido', from).expect(410);
      expect((await cancel('desconhecido', from).expect(429)).body.error).toBe('RATE_LIMITED');
      expect(await emailOf(ana.userId)).toBe(email);
    });

    it('o endereço antigo ocupado: 409, nada muda, o Admin é alertado e o link segue valendo', async () => {
      const ana = await signedInUser({ app });
      const { email, token } = await change(ana.cookie, ana.email);
      const intruder = await db.user.create({ data: { email: ana.email } });

      const refused = await cancel(token).expect(409);

      expect(refused.body.error).toBe('EMAIL_CHANGE_CANCEL_UNAVAILABLE');
      expect(await emailOf(ana.userId)).toBe(email);
      expect(await alertOf(ana.userId, 'email_change_cancel_blocked')).not.toBeNull();

      await db.user.update({ where: { id: intruder.id }, data: { email: newAddress() } });
      await cancel(token).expect(200);
      expect(await emailOf(ana.userId)).toBe(ana.email);
    });

    it('a troca que vale no meio do login derruba a sessão que ele abriria pelo endereço antigo', async () => {
      const ana = await signedInUser({ app });
      const email = newAddress();
      await ask(ana.cookie, email).expect(202);
      const emailCode = await codeFor(email);
      await send('post', '/v1/auth/login-challenges', null, { email: ana.email }).expect(202);
      const [loginCode] = await loginEmailCodes({ to: ana.email, count: 1 });
      // A troca confirma depois de o login ler a conta e antes de ele abrir a sessão.
      const accounts = app.get<UserAccounts>(USER_ACCOUNTS, { strict: false });
      const ensureIdentity = accounts.ensureIdentity.bind(accounts);
      const spy = jest.spyOn(accounts, 'ensureIdentity').mockImplementationOnce(async (input) => {
        await confirm(ana.cookie, emailCode).expect(200);
        await ensureIdentity(input);
      });

      const login = await send('post', '/v1/auth/login-challenges/verify', null, {
        email: ana.email,
        code: loginCode,
      });
      spy.mockRestore();

      expect(login.status).toBe(409);
      expect(login.body.error).toBe('EMAIL_RESERVED');
      expect(await emailOf(ana.userId)).toBe(email);
      expect(await db.session.count({ where: { userId: ana.userId, revokedAt: null } })).toBe(1);
      expect(await db.authIdentity.count({ where: { userId: ana.userId } })).toBe(0);
      expect(await db.user.count({ where: { email: ana.email } })).toBe(0);
    });

    it('o login do endereço antigo ao mesmo tempo que a confirmação: ou entra e cai, ou é recusado', async () => {
      const ana = await signedInUser({ app });
      const email = newAddress();
      await ask(ana.cookie, email).expect(202);
      const emailCode = await codeFor(email);
      await send('post', '/v1/auth/login-challenges', null, { email: ana.email }).expect(202);
      const [loginCode] = await loginEmailCodes({ to: ana.email, count: 1 });

      const [changed, login] = await Promise.all([
        confirm(ana.cookie, emailCode),
        send('post', '/v1/auth/login-challenges/verify', null, {
          email: ana.email,
          code: loginCode,
        }),
      ]);

      expect(changed.status).toBe(200);
      expect([200, 409]).toContain(login.status);
      if (login.status === 200) {
        const cookie = (login.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
        await me(cookie).expect(401);
      }
      expect(await db.user.count({ where: { email: ana.email } })).toBe(0);
    });

    it('(484(1)) - vencido o Cancelar, o endereço antigo volta a poder criar conta', async () => {
      const ana = await signedInUser({ app });
      await change(ana.cookie, ana.email);
      await age(ana.userId, 7 * DAY + 1000);

      await send('post', '/v1/auth/login-challenges', null, { email: ana.email }).expect(202);
      const [code] = await loginEmailCodes({ to: ana.email, count: 2 });
      const entered = await send('post', '/v1/auth/login-challenges/verify', null, {
        email: ana.email,
        code,
      }).expect(200);

      expect(entered.body.user).toMatchObject({ email: ana.email, isNew: true });
      expect(await db.user.count({ where: { email: ana.email } })).toBe(1);
    });

    it('(484(1)) - enquanto vale, o endereço antigo não vira conta nova nem destino de outra troca', async () => {
      const ana = await signedInUser({ app });
      await change(ana.cookie, ana.email);

      await send('post', '/v1/auth/login-challenges', null, { email: ana.email }).expect(202);
      // São dois e-mails ali: o aviso da troca e este código.
      const [code] = await loginEmailCodes({ to: ana.email, count: 2 });
      const refused = await send('post', '/v1/auth/login-challenges/verify', null, {
        email: ana.email,
        code,
      }).expect(409);
      expect(refused.body.error).toBe('EMAIL_RESERVED');
      expect(await db.user.count({ where: { email: ana.email } })).toBe(0);

      const bia = await signedInUser({ app, name: 'Bia Souza' });
      await ask(bia.cookie, ana.email).expect(202);
      await waitForInbox({ to: ana.email, subject: SUBJECT.inUse });
    });
  });

  describe('RN01 e RN03 - os endereços da conta não viram site de casamento', () => {
    it.each(['conta', 'cancelar-troca-email'])('o slug "%s" é reservado', async (slug) => {
      const ana = await signedInUser({ app });

      const answer = await http()
        .get('/v1/weddings/slug-availability')
        .query({ slug })
        .set('Cookie', ana.cookie)
        .expect(200);

      expect(answer.body).toMatchObject({ available: false, reason: 'reserved' });
    });
  });

  describe('RN04 a RN06 - o que a troca trava, segue e avisa', () => {
    it('RN05 - o convite pendente de outra pessoa ao endereço antigo cai, e quem convidou é avisado', async () => {
      const ana = await signedInUser({ app });
      const marcos = await signedInUser({ app, name: 'Marcos Rocha' });
      const { weddingId } = await seedWedding({ db, ownerId: marcos.userId });
      const invitation = await db.accessInvitation.create({
        data: {
          id: uuidV7(),
          weddingId,
          kind: 'partner',
          role: 'owner',
          email: ana.email,
          tokenHash: randomUUID(),
          invitedByUserId: marcos.userId,
          expiresAt: new Date(Date.now() + 30 * DAY),
        },
      });

      const staffInvite = await db.eventStaffAccess.create({
        data: {
          weddingId,
          email: ana.email,
          grantedByUserId: marcos.userId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + 30 * DAY),
        },
      });

      await change(ana.cookie, ana.email);

      expect(
        (await db.accessInvitation.findUniqueOrThrow({ where: { id: invitation.id } })).revokedAt,
      ).not.toBeNull();
      // Também o da equipe do evento: quem tem a caixa antiga não entra por ele.
      expect(
        (await db.eventStaffAccess.findUniqueOrThrow({ where: { id: staffInvite.id } })).revokedAt,
      ).not.toBeNull();
      expect(await textOf(marcos.email, SUBJECT.invitationRevoked)).toContain(ana.email);
    });

    it('RN05 - só com o convite da equipe do evento, quem convidou também é avisado', async () => {
      const ana = await signedInUser({ app });
      const marcos = await signedInUser({ app, name: 'Marcos Rocha' });
      const { weddingId } = await seedWedding({ db, ownerId: marcos.userId });
      const other = (await seedWedding({ db, ownerId: marcos.userId })).weddingId;
      const invite = (expiresAt: Date, wedding = weddingId) =>
        db.eventStaffAccess.create({
          data: {
            weddingId: wedding,
            email: ana.email,
            grantedByUserId: marcos.userId,
            tokenHash: randomUUID(),
            expiresAt,
          },
        });
      await invite(new Date(Date.now() + 30 * DAY));
      const expired = await invite(new Date(Date.now() - DAY), other);

      await change(ana.cookie, ana.email);

      expect(await textOf(marcos.email, SUBJECT.invitationRevoked)).toContain(ana.email);
      // O convite vencido cai sem aviso: um só e-mail chega.
      expect(await inbox({ to: marcos.email, subject: SUBJECT.invitationRevoked })).toHaveLength(1);
      expect(
        (await db.eventStaffAccess.findUniqueOrThrow({ where: { id: expired.id } })).revokedAt,
      ).not.toBeNull();
    });

    it('RN06 - o contato do casal segue o e-mail novo, e o aviso aparece à outra pessoa dona, não a quem trocou nem à colaboradora', async () => {
      const { ana, marcos, juliana, weddingId } = await couple();
      const { email } = await change(ana.cookie, ana.email);

      expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).contactEmail).toBe(
        email,
      );
      expect((await dashboard(marcos.cookie, weddingId)).contactEmailChange).toEqual({
        email,
        changedAt: expect.any(String),
        until: expect.any(String),
      });
      expect((await dashboard(ana.cookie, weddingId)).contactEmailChange).toBeNull();
      expect((await dashboard(juliana.cookie, weddingId)).contactEmailChange).toBeNull();

      await age(ana.userId, 7 * DAY);
      expect((await dashboard(marcos.cookie, weddingId)).contactEmailChange).toBeNull();
    });

    it('RN06 - o contato diferente do endereço antigo fica como está, sem aviso', async () => {
      const { ana, marcos, weddingId } = await couple();
      const contact = `contato.${randomUUID()}@gmail.com`;
      await db.wedding.update({ where: { id: weddingId }, data: { contactEmail: contact } });
      await change(ana.cookie, ana.email);

      expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).contactEmail).toBe(
        contact,
      );
      expect((await dashboard(marcos.cookie, weddingId)).contactEmailChange).toBeNull();
    });

    it('RN04 - por 48 h a chave Pix e a remoção de pessoas ficam travadas; a de convidados, não', async () => {
      const { ana, juliana, weddingId } = await couple();
      await change(ana.cookie, ana.email);

      expect(
        (await send('post', pixKey(weddingId), ana.cookie, newPixKey()).expect(409)).body.error,
      ).toBe('RECENT_ACCESS_CHANGE');
      const membership = await db.membership.findFirstOrThrow({
        where: { weddingId, userId: juliana.userId },
      });
      const removal = await http()
        .delete(`/v1/weddings/${weddingId}/memberships/${membership.id}`)
        .set('Cookie', ana.cookie)
        .set('Origin', ORIGIN)
        .expect(409);
      expect(removal.body.error).toBe('RECENT_ACCESS_CHANGE');

      const party = await send('post', `/v1/weddings/${weddingId}/parties`, ana.cookie, {
        name: 'Família Moreira',
        guests: [
          { name: 'Célia Moreira', ageGroup: 'adult' },
          { name: 'Davi Moreira', ageGroup: 'adult' },
        ],
      }).expect(201);
      const guest = await db.guest.findFirstOrThrow({
        where: { partyId: (party.body as { id: string }).id, name: 'Davi Moreira' },
      });
      await http()
        .delete(`/v1/weddings/${weddingId}/guests/${guest.id}`)
        .set('Cookie', ana.cookie)
        .set('Origin', ORIGIN)
        .expect(200);
      const removed = await db.guest.findUniqueOrThrow({ where: { id: guest.id } });
      expect(removed.deletedAt).not.toBeNull();
    });

    it('(484(2)) - a chave pedida no 3º dia, mesmo a primeira, só vale quando o Cancelar vencer', async () => {
      const { ana, marcos, weddingId } = await couple();
      await change(ana.cookie, ana.email);
      await age(ana.userId, 3 * DAY);
      const anaNow = await emailOf(ana.userId);
      const cancelUntil = (await db.emailChange.findFirstOrThrow({ where: { userId: ana.userId } }))
        .cancelExpiresAt;

      await send('post', pixKey(weddingId), ana.cookie, newPixKey()).expect(201);
      const before = await http().get(pixKey(weddingId)).set('Cookie', ana.cookie).expect(200);
      expect(before.body.pending).toMatchObject({ cause: 'email_change', activeFrom: null });
      await confirmPixKey(weddingId, ana.cookie, anaNow);

      const seen = await http().get(pixKey(weddingId)).set('Cookie', marcos.cookie).expect(200);
      expect(seen.body.current).toBeNull();
      expect(seen.body.pending).toMatchObject({
        status: 'pending_activation',
        cause: 'email_change',
        activeFrom: cancelUntil.toISOString(),
      });
      expect(await textOf(marcos.email, SUBJECT.deferredFirst)).toContain(
        'Como um e-mail de acesso foi trocado há pouco',
      );
      const admin = await staffUser({ app, role: 'admin' });
      await send('post', `/v1/admin/weddings/${weddingId}/support-sessions`, admin.cookie, {
        reason: 'Casal pediu ajuda com a chave Pix.',
      }).expect(201);
      const viewing = await http().get(pixKey(weddingId)).set('Cookie', admin.cookie).expect(200);
      expect(viewing.body.pending).toMatchObject({ cause: 'email_change' });
      expect((await dashboard(admin.cookie, weddingId)).contactEmailChange).toMatchObject({
        email: anaNow,
      });

      await worker
        .get(ActivateWeddingPixKeys)
        .execute({ now: new Date(cancelUntil.getTime() + 1), weddingId });
      expect(await db.pixKey.findFirstOrThrow({ where: { weddingId } })).toMatchObject({
        status: 'active',
      });
    });

    it('(484(2)) - mudar só o nome ou a cidade da chave, que é a mesma, não espera o Cancelar', async () => {
      const { ana, weddingId } = await couple();
      await send('post', pixKey(weddingId), ana.cookie, newPixKey()).expect(201);
      await confirmPixKey(weddingId, ana.cookie, ana.email);
      const { email } = await change(ana.cookie, ana.email);
      await age(ana.userId, 3 * DAY);

      await send('post', `${pixKey(weddingId)}/holder`, ana.cookie, {
        holderName: 'Ana B. Moreira',
        city: 'Valinhos',
      }).expect(201);
      const link = /chave-pix\/confirmar#w=[\w-]+&t=([\w-]+)/.exec(
        await textOf(email, SUBJECT.holderConfirm),
      );
      await send('post', `${pixKey(weddingId)}/confirm`, ana.cookie, { token: link![1] }).expect(
        200,
      );

      const holder = await db.pixKey.findFirstOrThrow({ where: { weddingId, kind: 'holder' } });
      expect(holder.activationCause).toBeNull();
      const cancelUntil = (await db.emailChange.findFirstOrThrow({ where: { userId: ana.userId } }))
        .cancelExpiresAt;
      expect(holder.activeFrom!.getTime()).toBeLessThan(cancelUntil.getTime());
    });

    it('RN03 - o Cancelar derruba a chave pedida depois da troca e avisa as pessoas donas', async () => {
      const { ana, weddingId } = await couple();
      const { token } = await change(ana.cookie, ana.email);
      await age(ana.userId, 3 * DAY);
      await send('post', pixKey(weddingId), ana.cookie, newPixKey()).expect(201);

      const canceled = await cancel(token).expect(200);

      expect(canceled.body.pixKeyCanceled).toBe(true);
      expect(await db.pixKey.findFirstOrThrow({ where: { weddingId } })).toMatchObject({
        status: 'canceled',
      });
      expect(
        await db.pixKeyNotice.count({ where: { weddingId, kind: 'registration_canceled' } }),
      ).toBe(2);
    });

    it('(484(2)) - da pessoa indicadora: a chave espera o Cancelar e, cancelada, o repasse pedido fica retido', async () => {
      const seeded = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const oldEmail = await emailOf(seeded.userId);
      const cookie = await openSession({ app, userId: seeded.userId });
      const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
      await send('put', '/v1/me/referrer/tax-id', cookie, {
        taxIdType: 'cpf',
        taxId: randomCpf(),
      }).expect(200);
      // A chave que já valia antes da troca.
      const requestKey = async (from: string, subject: string, session: string) => {
        await send('post', '/v1/me/referrer/pix-keys', session, {
          keyType: 'email',
          key: `chave.${randomUUID().slice(0, 8)}@gmail.com`,
        }).expect(201);
        const link = /confirmar\?token=([\w%-]+)/.exec(await textOf(from, subject));
        return send('post', '/v1/me/referrer/pix-keys/confirm', session, {
          token: decodeURIComponent(link![1]),
        }).expect(200);
      };
      await requestKey(oldEmail, SUBJECT.referrerConfirm, cookie);
      const { email, token } = await change(cookie, oldEmail);
      await age(seeded.userId, 3 * DAY);
      const cancelUntil = (
        await db.emailChange.findFirstOrThrow({ where: { userId: seeded.userId } })
      ).cancelExpiresAt;
      const confirmed = await requestKey(email, SUBJECT.referrerChange, cookie);
      expect(confirmed.body).toMatchObject({
        status: 'pending_activation',
        activeFrom: cancelUntil.toISOString(),
      });
      const listed = await http().get('/v1/me/referrer/pix-keys').set('Cookie', cookie).expect(200);
      expect(listed.body.items[0]).toMatchObject({ cause: 'email_change' });

      const payout = await db.payout.create({
        data: {
          id: uuidV7(),
          referrerId: referrer.id,
          amountCents: 10_000,
          status: 'requested',
          requestedAt: new Date(),
          pixKeyId: (
            await db.referrerPixKey.findFirstOrThrow({
              where: { referrerId: referrer.id, status: 'active' },
            })
          ).id,
          pixKeyMasked: 'jul***@gmail.com',
          externalRef: randomUUID(),
          idempotencyKey: randomUUID(),
        },
      });

      expect((await cancel(token).expect(200)).body.pixKeyCanceled).toBe(true);

      expect(await db.payout.findUniqueOrThrow({ where: { id: payout.id } })).toMatchObject({
        status: 'held',
        holdReason: 'pix_key_change',
        manualHold: true,
      });
      expect((await alertOf(seeded.userId, 'email_change_canceled'))?.data).toMatchObject({
        pixKeysCanceled: 1,
        payoutHeldId: payout.id,
      });
      // Uma chave nova, sem relação com a troca, ativa depois: a rotina das chaves
      // não solta o repasse retido; só o Admin.
      const again = await openSession({ app, userId: seeded.userId });
      await requestKey(oldEmail, SUBJECT.referrerChange, again);
      const activation = new Date(Date.now() + 49 * HOUR);
      const activated = await worker
        .get(ActivatePixKeys)
        .execute({ now: activation, referrerId: referrer.id });
      expect(activated.activated).toBe(1);
      expect(await db.payout.findUniqueOrThrow({ where: { id: payout.id } })).toMatchObject({
        status: 'held',
        manualHold: true,
      });
    });
  });

  describe('RN07 - o suporte', () => {
    const REASON = 'Pessoa perdeu o acesso ao e-mail antigo.';
    const byWedding = (cookie: string, weddingId: string, userId: string, newEmail: string) =>
      send('put', `/v1/admin/weddings/${weddingId}/access-email`, cookie, {
        userId,
        newEmail,
        checks: { eventDateAndCity: true, partnerName: true },
        reason: REASON,
      });
    const byReferrer = (cookie: string, referrerId: string, newEmail: string, taxId: string) =>
      send('put', `/v1/admin/referrers/${referrerId}/access-email`, cookie, {
        newEmail,
        taxId,
        reason: REASON,
      });

    async function planner({ taxId }: { taxId?: string } = {}) {
      const seeded = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const cookie = await openSession({ app, userId: seeded.userId });
      if (taxId)
        await send('put', '/v1/me/referrer/tax-id', cookie, { taxIdType: 'cpf', taxId }).expect(
          200,
        );
      const { id } = await db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
      return { ...seeded, referrerId: id, cookie, email: await emailOf(seeded.userId) };
    }
    const detail = async (cookie: string, referrerId: string) =>
      (await http().get(`/v1/admin/referrers/${referrerId}`).set('Cookie', cookie).expect(200)).body
        .referrer as {
        userId: string;
        accessEmailChange: {
          taxIdCheck: boolean;
          lockedUntil: string | null;
          adminOnlyUntil: string | null;
        };
      };

    it('pela pessoa indicadora, com o CPF conferido pelo hash, que não vai a log nem a alerta', async () => {
      const support = await staffUser({ app, role: 'support' });
      const cpf = randomCpf();
      const juliana = await planner({ taxId: cpf });
      expect(await detail(support.cookie, juliana.referrerId)).toMatchObject({
        userId: juliana.userId,
        accessEmailChange: { taxIdCheck: true, lockedUntil: null, adminOnlyUntil: null },
      });
      const target = newAddress();

      await byReferrer(support.cookie, juliana.referrerId, target, cpf).expect(200);

      expect(await emailOf(juliana.userId)).toBe(target);
      await me(juliana.cookie).expect(401);
      const alert = await db.alert.findFirstOrThrow({
        where: { type: 'access_email_changed', entityId: juliana.userId },
      });
      expect(alert).toMatchObject({
        weddingId: null,
        data: {
          byRole: 'support',
          byUserId: support.userId,
          repeatWithin7Days: false,
          referrerId: juliana.referrerId,
        },
      });
      const logs = await db.applicationLog.findMany({
        where: { actorUserId: support.userId },
      });
      expect(JSON.stringify([logs, alert])).not.toContain(cpf);
    });

    it('RN01 - a troca feita pelo suporte não conta no limite de 7 dias da própria pessoa', async () => {
      const support = await staffUser({ app, role: 'support' });
      const { ana, weddingId } = await couple();
      const bySupport = newAddress();
      await byWedding(support.cookie, weddingId, ana.userId, bySupport).expect(200);

      const cookie = await openSession({ app, userId: ana.userId });
      const own = newAddress();
      await ask(cookie, own).expect(202);
      await confirm(cookie, await codeFor(own)).expect(200);
      expect(await emailOf(ana.userId)).toBe(own);
    });

    it('sem CPF ou CNPJ cadastrado não há o que conferir: CHECKS_REQUIRED', async () => {
      const support = await staffUser({ app, role: 'support' });
      const juliana = await planner();
      expect((await detail(support.cookie, juliana.referrerId)).accessEmailChange.taxIdCheck).toBe(
        false,
      );

      const refused = await byReferrer(
        support.cookie,
        juliana.referrerId,
        newAddress(),
        randomCpf(),
      ).expect(422);

      expect(refused.body.error).toBe('CHECKS_REQUIRED');
    });

    it('3 documentos errados travam; só o Admin libera', async () => {
      const support = await staffUser({ app, role: 'support' });
      const admin = await staffUser({ app, role: 'admin' });
      const cpf = randomCpf();
      const juliana = await planner({ taxId: cpf });
      for (const wrong of [randomCpf(), randomCpf(), '111']) {
        const refused = await byReferrer(
          support.cookie,
          juliana.referrerId,
          newAddress(),
          wrong,
        ).expect(422);
        expect(refused.body.error).toBe('CHECKS_FAILED');
      }
      expect(
        (await byReferrer(support.cookie, juliana.referrerId, newAddress(), cpf).expect(409)).body
          .error,
      ).toBe('ACCESS_EMAIL_LOCKED');
      expect(
        (await detail(support.cookie, juliana.referrerId)).accessEmailChange.lockedUntil,
      ).not.toBeNull();
      const unlockUrl = `/v1/admin/referrers/${juliana.referrerId}/access-email-unlock`;
      await send('post', unlockUrl, support.cookie, { reason: REASON }).expect(403);
      await send('post', unlockUrl, admin.cookie, { reason: REASON }).expect(200);

      await byReferrer(support.cookie, juliana.referrerId, newAddress(), cpf).expect(200);
    });

    it('(484(11)) - com um Cancelar valendo, só o Admin troca, nas duas rotas; o link continua e desfaz as duas trocas', async () => {
      const support = await staffUser({ app, role: 'support' });
      const admin = await staffUser({ app, role: 'admin' });
      const { ana, weddingId } = await couple();
      const own = await change(ana.cookie, ana.email);
      // Passados os 7 dias da 2ª troca não há como; no 3º dia valem as duas regras.
      await age(ana.userId, 3 * DAY);
      const byAdmin = newAddress();
      expect(
        (await byWedding(support.cookie, weddingId, ana.userId, byAdmin).expect(403)).body.error,
      ).toBe('ACCESS_EMAIL_CHANGE_TOO_SOON');

      await byWedding(admin.cookie, weddingId, ana.userId, byAdmin).expect(200);
      // O endereço da troca própria ficou livre; o de antes dela segue reservado.
      expect(await db.user.count({ where: { email: own.email } })).toBe(0);
      const bia = await signedInUser({ app, name: 'Bia Souza' });
      await ask(bia.cookie, own.email).expect(202);
      await waitForInbox({ to: own.email, subject: SUBJECT.code });

      await cancel(own.token).expect(200);

      expect(await emailOf(ana.userId)).toBe(ana.email);
      expect((await alertOf(ana.userId, 'email_change_canceled'))?.data).toMatchObject({
        adminChangeReverted: true,
      });

      const cpf = randomCpf();
      const juliana = await planner({ taxId: cpf });
      // A sessão dela é recente: pode trocar o próprio e-mail.
      await change(juliana.cookie, juliana.email);
      await owner.query(`UPDATE users SET access_email_changed_at = NULL WHERE id = $1`, [
        juliana.userId,
      ]);
      expect(
        (await byReferrer(support.cookie, juliana.referrerId, newAddress(), cpf).expect(403)).body
          .error,
      ).toBe('ACCESS_EMAIL_CHANGE_TOO_SOON');
      expect(
        (await detail(support.cookie, juliana.referrerId)).accessEmailChange.adminOnlyUntil,
      ).not.toBeNull();
    });

    it('(484(1)) - o endereço reservado por outra pessoa: EMAIL_IN_USE nas duas rotas', async () => {
      const admin = await staffUser({ app, role: 'admin' });
      const bia = await signedInUser({ app, name: 'Bia Souza' });
      await change(bia.cookie, bia.email);
      const { ana, weddingId } = await couple();
      const cpf = randomCpf();
      const juliana = await planner({ taxId: cpf });

      expect(
        (await byWedding(admin.cookie, weddingId, ana.userId, bia.email).expect(409)).body.error,
      ).toBe('EMAIL_IN_USE');
      expect(
        (await byReferrer(admin.cookie, juliana.referrerId, bia.email, cpf).expect(409)).body.error,
      ).toBe('EMAIL_IN_USE');
    });
  });
});
