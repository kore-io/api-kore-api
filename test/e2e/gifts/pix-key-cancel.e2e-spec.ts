import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms: number) => new Date(Date.now() - ms);

function emailKey(prefix = 'ana') {
  const key = `${prefix}.${randomUUID().slice(0, 8)}@gmail.com`;
  return { keyType: 'email', key, holderName: 'Ana Beatriz Moreira', city: 'Campinas' };
}
/** Um IP por caso, para o limite de falhas de um não alcançar o outro. */
const ip = () => `203.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

const SUBJECT = {
  first: 'Confirme a chave Pix dos presentes',
  firstOther: 'Pedido de cadastro da chave Pix',
  change: 'Confirme a troca da chave Pix',
  changeOther: 'Pedido de troca da chave Pix',
  changeConfirmed: 'Troca da chave Pix confirmada',
  holder: 'Confirme a mudança na chave Pix',
  changeCanceled: 'Troca da chave Pix cancelada',
  registrationCanceled: 'Cadastro da chave Pix cancelado',
  holderCanceled: 'Mudança na chave Pix cancelada',
};

/**
 * Cancelar o pedido da chave Pix do casal, pelo app e pelo e-mail sem login
 * (Chave Pix do casal RN10, RN13, RN14, RN18 e RN19; decisões 360, 375, D7, 379,
 * 380 e 383(1)).
 */
describe('Chave Pix do casal: cancelar (banco real)', () => {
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

  async function couple() {
    const ana = await signedInUser({ app });
    const marcos = await signedInUser({ app, name: 'Marcos Rocha' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    await db.membership.updateMany({
      where: { weddingId },
      data: { createdAt: ago(10 * 24 * HOUR) },
    });
    await db.membership.create({
      data: { weddingId, userId: marcos.userId, role: 'owner', createdAt: ago(9 * 24 * HOUR) },
    });
    return { weddingId, ana, marcos, juliana };
  }
  type Couple = Awaited<ReturnType<typeof couple>>;

  const base = (weddingId: string) => `/v1/weddings/${weddingId}/pix-key`;
  const post = (url: string, cookie: string, body: object) =>
    http().post(url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  const ask = async (c: Couple, body: object = emailKey()) =>
    (await post(base(c.weddingId), c.ana.cookie, body).expect(201)).body as { id: string };
  const cancel = (c: Couple, cookie: string, id: string) =>
    http()
      .delete(`${base(c.weddingId)}/${id}`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN);
  const byLink = (token: string, from = ip()) =>
    http()
      .post('/v1/pix-key-cancellations')
      .set('Origin', APP_ORIGIN)
      .set('X-Forwarded-For', from)
      .send({ token });

  async function textOf(to: string, subject: string, count = 1) {
    const [latest] = await waitForInbox({ to, subject, count });
    return messageText({ id: latest.ID });
  }
  async function tokenFrom(to: string, subject: string, count = 1) {
    const text = await textOf(to, subject, count);
    const match = /cancelar-troca-pix#t=([\w-]+)/.exec(text);
    if (!match) throw new Error('E-mail sem o link de cancelar.');
    return match[1];
  }
  async function confirm(c: Couple, subject: string, count = 1) {
    const text = await textOf(c.ana.email, subject, count);
    const token = /chave-pix\/confirmar#w=[\w-]+&t=([\w-]+)/.exec(text)![1];
    await post(`${base(c.weddingId)}/confirm`, c.ana.cookie, { token }).expect(200);
  }
  async function withKey(c: Couple) {
    await ask(c);
    await confirm(c, SUBJECT.first);
  }

  const key = (id: string) => db.pixKey.findUniqueOrThrow({ where: { id } });
  const alerts = (weddingId: string) => db.alert.findMany({ where: { weddingId } });
  const openTokens = (pixKeyId: string) =>
    db.pixKeyCancelToken.count({ where: { pixKeyId, usedAt: null } });

  describe('Pelo e-mail, sem login (RN10)', () => {
    it('RN10, RN13 e RN14 - o token cancela a troca uma vez, mata os outros links, abre o alerta e avisa as duas pessoas', async () => {
      const c = await couple();
      await withKey(c);
      const { id } = await ask(c, emailKey('nova'));
      const marcosFirst = await tokenFrom(c.marcos.email, SUBJECT.changeOther);
      await confirm(c, SUBJECT.change);
      const marcosSecond = await tokenFrom(c.marcos.email, SUBJECT.changeConfirmed);
      expect(marcosSecond).not.toBe(marcosFirst);

      const canceled = await byLink(marcosFirst).expect(200);

      expect(canceled.body).toEqual({ canceled: true });
      expect(await key(id)).toMatchObject({
        status: 'canceled',
        cancelReason: 'link',
        canceledByUserId: c.marcos.userId,
      });
      expect(await openTokens(id)).toBe(0);
      // O usado e o outro e-mail da mesma pessoa não valem mais.
      for (const token of [marcosFirst, marcosSecond])
        expect((await byLink(token).expect(404)).body.error).toBe('PIX_KEY_NOT_FOUND');
      expect(await alerts(c.weddingId)).toEqual([
        expect.objectContaining({
          type: 'pix_key_change_canceled',
          entityType: 'wedding',
          data: { via: 'link', kind: 'change' },
        }),
      ]);
      for (const person of [c.ana, c.marcos]) {
        const text = await textOf(person.email, SUBJECT.changeCanceled);
        expect(text).toContain('A chave atual continua valendo.');
        expect(text).toContain('Se nenhuma das duas pessoas do casal cancelou');
      }
      const log = await db.applicationLog.findFirstOrThrow({
        where: { weddingId: c.weddingId, action: 'pix_key.canceled' },
      });
      expect(log).toMatchObject({
        actorKind: 'user',
        actorUserId: c.marcos.userId,
        data: { reason: 'link', kind: 'change' },
      });
      expect(log.ipHash).toEqual(expect.any(String));
      expect(JSON.stringify(log)).not.toContain(marcosFirst);
      const screen = await http().get(base(c.weddingId)).set('Cookie', c.ana.cookie).expect(200);
      expect(screen.body).toMatchObject({ pending: null, changeInProgressUntil: null });
      expect(screen.body.current).not.toBeNull();
    });

    it('RN10 e decisão 383(1) - o cancelar o cadastro: e-mail próprio, o alerta com o tipo, e o link de confirmar morre', async () => {
      const c = await couple();
      const { id } = await ask(c);
      const token = await tokenFrom(c.marcos.email, SUBJECT.firstOther);
      const confirmation = await textOf(c.ana.email, SUBJECT.first);

      await byLink(token).expect(200);

      expect(await key(id)).toMatchObject({ status: 'canceled', cancelReason: 'link' });
      expect((await alerts(c.weddingId)).map((alert) => alert.data)).toEqual([
        { via: 'link', kind: 'first' },
      ]);
      for (const person of [c.ana, c.marcos])
        expect(await textOf(person.email, SUBJECT.registrationCanceled)).toContain(
          'Vocês podem fazer o cadastro de novo.',
        );
      const confirmToken = /&t=([\w-]+)/.exec(confirmation)![1];
      await post(`${base(c.weddingId)}/confirm`, c.ana.cookie, { token: confirmToken }).expect(404);
    });

    it('RN10 - quem deixou de ser dono, o pedido vencido e um token inventado: 404, e nada muda', async () => {
      const c = await couple();
      const { id } = await ask(c);
      const token = await tokenFrom(c.marcos.email, SUBJECT.firstOther);

      await db.pixKey.update({ where: { id }, data: { confirmExpiresAt: ago(MINUTE) } });
      await byLink(token).expect(404);
      await db.pixKey.update({
        where: { id },
        data: { confirmExpiresAt: new Date(Date.now() + HOUR) },
      });
      await db.membership.updateMany({
        where: { weddingId: c.weddingId, userId: c.marcos.userId },
        data: { removedAt: new Date() },
      });
      await byLink(token).expect(404);
      await byLink('um-token-inventado').expect(404);

      expect((await key(id)).status).toBe('pending_confirmation');
      expect(await alerts(c.weddingId)).toEqual([]);
    });

    it('RN10 - passada a hora, o link não cancela a chave que já vale, mesmo antes de a rotina rodar', async () => {
      const c = await couple();
      await withKey(c);
      const { id } = await ask(c, emailKey('nova'));
      const token = await tokenFrom(c.marcos.email, SUBJECT.changeOther);
      await confirm(c, SUBJECT.change);
      await db.pixKey.update({ where: { id }, data: { activeFrom: ago(MINUTE) } });

      await byLink(token).expect(404);

      expect((await key(id)).status).toBe('active');
      expect(await alerts(c.weddingId)).toEqual([]);
    });

    it('RN10 - dois links ao mesmo tempo: um cancela, o outro não vale mais', async () => {
      const c = await couple();
      await withKey(c);
      await ask(c, emailKey('nova'));
      const tokens = await Promise.all([
        tokenFrom(c.ana.email, SUBJECT.change),
        tokenFrom(c.marcos.email, SUBJECT.changeOther),
      ]);

      const answers = await Promise.all(tokens.map((token) => byLink(token)));

      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 404]);
    });

    it('RN10 - 20 links que não valem por minuto por IP; o que vale não conta', async () => {
      const c = await couple();
      await ask(c);
      const token = await tokenFrom(c.marcos.email, SUBJECT.firstOther);
      const from = ip();

      await byLink(token, from).expect(200);
      for (let attempt = 0; attempt < 20; attempt++)
        await byLink(`falso-${attempt}`, from).expect(404);

      expect((await byLink('falso', from).expect(429)).body.error).toBe('RATE_LIMITED');
      await byLink('falso', ip()).expect(404);
    });

    it('RN10 - só o POST, das origens do app e com o token', async () => {
      await http().get('/v1/pix-key-cancellations').expect(404);
      await http()
        .post('/v1/pix-key-cancellations')
        .set('Origin', 'http://exemplo.com')
        .send({ token: 'x' })
        .expect(403);
      await byLink('').expect(400);
    });
  });

  describe('Pelo app (RN10, RN13 e RN14)', () => {
    it('RN10 e RN13 - a outra pessoa cancela a troca: alerta pelo app, e-mail às duas e o log', async () => {
      const c = await couple();
      await withKey(c);
      const { id } = await ask(c, emailKey('nova'));
      await confirm(c, SUBJECT.change);

      await cancel(c, c.marcos.cookie, id).expect(204);

      expect(await key(id)).toMatchObject({
        status: 'canceled',
        cancelReason: 'user',
        canceledByUserId: c.marcos.userId,
      });
      expect(await openTokens(id)).toBe(0);
      expect((await alerts(c.weddingId)).map((alert) => alert.data)).toEqual([
        { via: 'app', kind: 'change' },
      ]);
      for (const person of [c.ana, c.marcos]) await textOf(person.email, SUBJECT.changeCanceled);
      const log = await db.applicationLog.findFirstOrThrow({
        where: { weddingId: c.weddingId, action: 'pix_key.canceled' },
      });
      expect(log.data).toMatchObject({ reason: 'user', kind: 'change' });
      expect((await cancel(c, c.ana.cookie, id).expect(404)).body.error).toBe('PIX_KEY_NOT_FOUND');
    });

    it('RN13 - quem pediu cancela a própria troca: e-mail, sem alerta', async () => {
      const c = await couple();
      await withKey(c);
      const { id } = await ask(c, emailKey('nova'));

      await cancel(c, c.ana.cookie, id).expect(204);

      await textOf(c.marcos.email, SUBJECT.changeCanceled);
      expect(await alerts(c.weddingId)).toEqual([]);
    });

    it('RN10 (decisão 380(5)) - cancelar o cadastro pelo app não manda e-mail nem abre alerta', async () => {
      const c = await couple();
      const { id } = await ask(c);
      await textOf(c.marcos.email, SUBJECT.firstOther);
      const confirmText = await textOf(c.ana.email, SUBJECT.first);
      const [, confirmToken] = /chave-pix\/confirmar#w=[\w-]+&t=([\w-]+)/.exec(confirmText)!;

      await cancel(c, c.marcos.cookie, id).expect(204);

      // O link de confirmar deixa de valer.
      await post(`${base(c.weddingId)}/confirm`, c.ana.cookie, { token: confirmToken }).expect(404);
      expect((await key(id)).status).toBe('canceled');
      expect(await alerts(c.weddingId)).toEqual([]);
      // Só o aviso do pedido chegou.
      expect((await inbox({ to: c.marcos.email })).map((message) => message.Subject)).toEqual([
        SUBJECT.firstOther,
      ]);
    });

    it('RN08 e RN14 - cancelar a mudança de nome avisa as duas pessoas, sem alerta', async () => {
      const c = await couple();
      await withKey(c);
      const asked = await post(`${base(c.weddingId)}/holder`, c.ana.cookie, {
        holderName: 'Ana Rocha',
        city: 'Valinhos',
      }).expect(201);

      await cancel(c, c.marcos.cookie, asked.body.id as string).expect(204);

      for (const person of [c.ana, c.marcos])
        expect(await textOf(person.email, SUBJECT.holderCanceled)).toContain(
          'O nome e a cidade atuais continuam.',
        );
      expect(await alerts(c.weddingId)).toEqual([]);
    });

    it('RN05, RN10 e RN19 - exige sessão recente e o casal; bloqueado e exclusão agendada recusam; a chave ativa e um id qualquer dão 404', async () => {
      const c = await couple();
      await withKey(c);
      const active = await db.pixKey.findFirstOrThrow({
        where: { weddingId: c.weddingId, status: 'active' },
      });
      const { id } = await ask(c, emailKey('nova'));

      for (const missing of [active.id, randomUUID(), 'nao-e-uuid'])
        await cancel(c, c.ana.cookie, missing).expect(404);
      expect((await cancel(c, c.juliana.cookie, id).expect(403)).body.error).toBe(
        'ACTION_NOT_ALLOWED',
      );
      await db.session.updateMany({
        where: { userId: c.marcos.userId },
        data: { authenticatedAt: ago(2 * HOUR) },
      });
      expect((await cancel(c, c.marcos.cookie, id).expect(403)).body.error).toBe('REAUTH_REQUIRED');
      await db.wedding.update({ where: { id: c.weddingId }, data: { blockedAt: new Date() } });
      expect((await cancel(c, c.ana.cookie, id).expect(403)).body.error).toBe('WEDDING_BLOCKED');
      await db.wedding.update({
        where: { id: c.weddingId },
        data: { blockedAt: null, deletionScheduledFor: new Date('2027-01-10') },
      });
      expect((await cancel(c, c.ana.cookie, id).expect(409)).body.error).toBe(
        'WEDDING_DELETION_SCHEDULED',
      );
      expect((await key(id)).status).toBe('pending_confirmation');
    });
  });
});
