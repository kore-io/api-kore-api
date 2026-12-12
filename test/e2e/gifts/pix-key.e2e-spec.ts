import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ActivateWeddingPixKeys } from '@/modules/gifts/application/pix-key/activate-pix-keys.use-case';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';
import { markAccountDeleted } from '../support/factories/deleted-accounts';

const APP_ORIGIN = 'http://localhost:5173';
const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? 'http://localhost:8025';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const ago = (ms: number) => new Date(Date.now() - ms);

/** Uma chave de e-mail nova a cada chamada: o hash é comparado no banco inteiro (RN13). */
function emailKey(prefix = 'ana') {
  const key = `${prefix}.${randomUUID().slice(0, 8)}@gmail.com`;
  return { keyType: 'email', key, holderName: 'Ana Beatriz Moreira', city: 'Campinas' };
}
const masked = (key: string) => `${key.slice(0, 3)}***@gmail.com`;

/**
 * A chave Pix do casal: pedir, confirmar, ler e ativar (Chave Pix do casal RN01,
 * RN05 a RN08 e RN12 a RN19; decisões 375, 379, 381(7), 382 e 383).
 */
describe('Chave Pix do casal: pedir, confirmar, ler e ativar (banco real)', () => {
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

  /** Ana e Marcos donos (os dois há 10 dias) e Juliana colaboradora. */
  async function couple({ owners = 2 }: { owners?: 1 | 2 } = {}) {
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
    if (owners === 2)
      await db.membership.create({
        data: {
          weddingId,
          userId: marcos.userId,
          role: 'owner',
          createdAt: ago(9 * 24 * HOUR),
        },
      });
    return { weddingId, ana, marcos, juliana };
  }
  type Couple = Awaited<ReturnType<typeof couple>>;

  const base = (weddingId: string) => `/v1/weddings/${weddingId}/pix-key`;
  const read = (weddingId: string, cookie: string) =>
    http().get(base(weddingId)).set('Cookie', cookie).expect(200);
  const post = (url: string, cookie: string, body: object) =>
    http().post(url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  const ask = (c: Couple, cookie: string, body: object = emailKey()) =>
    post(base(c.weddingId), cookie, body);
  const askHolder = (c: Couple, cookie: string, body: object) =>
    post(`${base(c.weddingId)}/holder`, cookie, body);
  const confirm = (c: Couple, cookie: string, token: string) =>
    post(`${base(c.weddingId)}/confirm`, cookie, { token });

  async function mail(to: string, subject: string, count = 1) {
    const [latest] = await waitForInbox({ to, subject, count });
    const text = await messageText({ id: latest.ID });
    const response = await fetch(`${MAILPIT_API_URL}/api/v1/message/${latest.ID}`);
    const { HTML } = (await response.json()) as { HTML: string };
    return { text, html: HTML };
  }
  /** O token do link de confirmação do e-mail mais novo com esse assunto. */
  async function confirmToken(to: string, subject: string, count = 1) {
    const { text } = await mail(to, subject, count);
    const match = /chave-pix\/confirmar#w=([\w-]+)&t=([\w-]+)/.exec(text);
    if (!match) throw new Error('E-mail sem o link de confirmação.');
    return { weddingId: match[1], token: match[2] };
  }
  const SUBJECT = {
    first: 'Confirme a chave Pix dos presentes',
    change: 'Confirme a troca da chave Pix',
    holder: 'Confirme a mudança na chave Pix',
  };

  /** Pede e confirma; a primeira chave e o nome valem na hora. */
  async function withKey(c: Couple, data = emailKey()) {
    await ask(c, c.ana.cookie, data).expect(201);
    const { token } = await confirmToken(c.ana.email, SUBJECT.first);
    await confirm(c, c.ana.cookie, token).expect(200);
    return data;
  }

  /** Uma troca confirmada, em carência. */
  async function withChange(c: Couple) {
    const old = await withKey(c);
    const next = emailKey('nova');
    await ask(c, c.ana.cookie, next).expect(201);
    const { token } = await confirmToken(c.ana.email, SUBJECT.change);
    const confirmed = await confirm(c, c.ana.cookie, token).expect(200);
    return { old, next, activeFrom: confirmed.body.activeFrom as string };
  }

  /** A hora da troca chega: o banco guarda o instante no passado. */
  const reachActiveFrom = (weddingId: string) =>
    db.pixKey.updateMany({
      where: { weddingId, status: 'pending_activation' },
      data: { activeFrom: ago(MINUTE) },
    });

  const rows = (weddingId: string) =>
    db.pixKey.findMany({ where: { weddingId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

  describe('A primeira chave (RN06)', () => {
    it('RN06, RN14 e RN18 - o link vai a quem pediu, a outra pessoa recebe o cancelar, e a chave vale na confirmação', async () => {
      const c = await couple();
      const data = emailKey();

      const asked = await ask(c, c.ana.cookie, data).expect(201);

      expect(asked.body).toEqual({
        id: expect.any(String),
        kind: 'first',
        emailMasked: 'ana***@kore.local',
        confirmExpiresAt: expect.any(String),
      });
      const minutes = (Date.parse(asked.body.confirmExpiresAt) - Date.now()) / MINUTE;
      expect(minutes).toBeGreaterThan(29);
      expect(minutes).toBeLessThanOrEqual(30);
      const waiting = await read(c.weddingId, c.marcos.cookie);
      expect(waiting.body).toMatchObject({
        current: null,
        pending: {
          kind: 'first',
          status: 'pending_confirmation',
          keyMasked: masked(data.key),
          requestedBy: {
            firstName: 'Ana',
            emailMasked: 'ana***@kore.local',
            isMe: false,
            accountDeleted: false,
          },
        },
      });
      const other = await mail(c.marcos.email, 'Pedido de cadastro da chave Pix');
      expect(other.text).toContain('Olá, Marcos.');
      expect(other.text).toContain(
        `Ana pediu o cadastro da chave Pix ${masked(data.key)}, no nome de Ana Beatriz Moreira`,
      );
      expect(other.text).toMatch(
        /Cancelar o cadastro: \S+\/cancelar-troca-pix#t=[\w-]+&p=cadastro/,
      );
      const mine = await mail(c.ana.email, SUBJECT.first);
      expect(mine.text).not.toContain('cancelar-troca-pix');

      const { weddingId, token } = await confirmToken(c.ana.email, SUBJECT.first);
      expect(weddingId).toBe(c.weddingId);
      const confirmed = await confirm(c, c.ana.cookie, token).expect(200);

      expect(confirmed.body.status).toBe('active');
      expect(Math.abs(Date.parse(confirmed.body.activeFrom) - Date.now())).toBeLessThan(MINUTE);
      const screen = await read(c.weddingId, c.ana.cookie);
      expect(screen.body).toMatchObject({
        restricted: false,
        current: { keyMasked: masked(data.key), holderName: data.holderName, city: data.city },
        pending: null,
        changeInProgressUntil: null,
        history: [{ kind: 'first', status: 'active', previousKeyMasked: null }],
      });
      expect(screen.headers['cache-control']).toBe('no-store');
      const notice = await mail(c.marcos.email, 'A chave Pix dos presentes foi cadastrada');
      expect(notice.text).toContain('desligue a seção Presentes no Editor do site');
      // O token de cancelar o cadastro morre com a confirmação; no banco, só o hash.
      const tokens = await db.pixKeyCancelToken.findMany({ where: { weddingId: c.weddingId } });
      expect(tokens).toHaveLength(1);
      expect(tokens[0]).toMatchObject({ userId: c.marcos.userId, usedAt: expect.any(Date) });
      expect(other.text).not.toContain(tokens[0].tokenHash);
    });

    it('RN16 e RN18 - a chave não fica aberta no banco, na resposta nem no log; o evento sai uma vez', async () => {
      const c = await couple();
      const data = await withKey(c);
      await db.pixKey.updateMany({ where: { weddingId: c.weddingId }, data: {} });

      const [row] = await rows(c.weddingId);
      expect(row.keyEncrypted).not.toContain(data.key);
      expect(row.keyHash).not.toContain(data.key);
      const screen = await read(c.weddingId, c.ana.cookie);
      expect(JSON.stringify(screen.body)).not.toContain(data.key);
      const logs = await db.applicationLog.findMany({
        where: { weddingId: c.weddingId, action: { startsWith: 'pix_key.' } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      expect(logs.map((log) => log.action)).toEqual(['pix_key.requested', 'pix_key.changed']);
      expect(JSON.stringify(logs)).not.toContain(data.key);
      expect(logs[0].data).toMatchObject({ kind: 'first', keyMasked: masked(data.key) });

      const stats = await db.weddingStats.findUniqueOrThrow({
        where: { weddingId: c.weddingId },
      });
      expect(stats.pixKeyActivatedAt).toEqual(expect.any(Date));
      // A troca não repete o evento nem move a marca.
      const next = emailKey('nova');
      await ask(c, c.ana.cookie, next).expect(201);
      const { token } = await confirmToken(c.ana.email, SUBJECT.change);
      await confirm(c, c.ana.cookie, token).expect(200);
      await reachActiveFrom(c.weddingId);
      await worker.get(ActivateWeddingPixKeys).execute({
        now: new Date(),
        weddingId: c.weddingId,
      });
      expect(
        (await db.weddingStats.findUniqueOrThrow({ where: { weddingId: c.weddingId } }))
          .pixKeyActivatedAt,
      ).toEqual(stats.pixKeyActivatedAt);
      expect(
        await db.productEvent.count({
          where: { name: 'chave_pix_ativa', occurredAt: stats.pixKeyActivatedAt! },
        }),
      ).toBe(1);
    });

    it('RN14 - com um convite pendente, só quem é dono recebe; assunto e pré-cabeçalho sem a chave nem o titular', async () => {
      const c = await couple({ owners: 1 });
      const data = await withKey(c);

      expect(await inbox({ to: c.marcos.email })).toEqual([]);
      const [message] = await waitForInbox({ to: c.ana.email, subject: SUBJECT.first });
      expect(message.Subject).not.toContain(data.key.slice(0, 3));
      const { html } = await mail(c.ana.email, SUBJECT.first);
      const preheader = /<span style="display:none[^>]*>([^<]*)</.exec(html)?.[1];
      expect(preheader).toBe('O link vale por 30 minutos.');
    });

    it('RN02 - o nome vira uma linha sem caracteres invisíveis, e o e-mail em HTML o escapa', async () => {
      const c = await couple();

      await ask(c, c.ana.cookie, {
        ...emailKey(),
        holderName: ' <script>x</script>\nAna‮ ',
      }).expect(201);

      const [row] = await rows(c.weddingId);
      expect(row.holderName).toBe('<script>x</script> Ana');
      const { html } = await mail(c.marcos.email, 'Pedido de cadastro da chave Pix');
      expect(html).toContain('&lt;script&gt;x&lt;/script&gt; Ana');
      expect(html).not.toContain('<script>');
    });
  });

  describe('Quem (RN01) e o Ver como o casal (RN12)', () => {
    it('RN01 - a colaboradora vê a chave mascarada e a data da troca, sem a chave nova, o histórico ou a trava', async () => {
      const c = await couple();
      const { old, next, activeFrom } = await withChange(c);

      const screen = await read(c.weddingId, c.juliana.cookie);

      expect(screen.body).toEqual({
        restricted: false,
        current: {
          keyType: 'email',
          keyMasked: masked(old.key),
          holderName: old.holderName,
          city: old.city,
          activeFrom: expect.any(String),
        },
        pending: null,
        changeInProgressUntil: activeFrom,
        history: null,
        recentAccessChangeUntil: null,
        recentAccessChangeCause: null,
      });
      expect(JSON.stringify(screen.body)).not.toContain(masked(next.key));
      for (const send of [
        () => ask(c, c.juliana.cookie),
        () => askHolder(c, c.juliana.cookie, { holderName: 'J', city: 'C' }),
        () => confirm(c, c.juliana.cookie, 'qualquer'),
      ])
        expect((await send().expect(403)).body.error).toBe('ACTION_NOT_ALLOWED');
      await http()
        .get(base(c.weddingId))
        .set('Cookie', (await signedInUser({ app })).cookie)
        .expect(404);
    });

    it('RN07 - passada a carência e antes da rotina, o casal e a colaboradora já veem a nova, e a leitura não grava', async () => {
      const c = await couple();
      const { next } = await withChange(c);
      await reachActiveFrom(c.weddingId);
      const before = await rows(c.weddingId);

      for (const person of [c.ana, c.juliana]) {
        const screen = await read(c.weddingId, person.cookie);
        expect(screen.body).toMatchObject({
          current: { keyMasked: masked(next.key) },
          changeInProgressUntil: null,
          pending: null,
        });
      }
      expect(await rows(c.weddingId)).toEqual(before);
    });

    it('RN12 (decisão 379(c)) - no Ver como o casal, o Admin vê como o casal e o suporte não vê nada da chave', async () => {
      const c = await couple();
      await withKey(c);
      const view = async (role: 'admin' | 'support') => {
        const staff = await staffUser({ app, role });
        await post(`/v1/admin/weddings/${c.weddingId}/support-sessions`, staff.cookie, {
          reason: 'Casal não acha a chave Pix.',
        }).expect(201);
        return (await read(c.weddingId, staff.cookie)).body as Record<string, unknown>;
      };

      expect(await view('support')).toMatchObject({
        restricted: true,
        current: null,
        pending: null,
        history: null,
        changeInProgressUntil: null,
      });
      const admin = await view('admin');
      expect(admin).toMatchObject({ restricted: false, history: [{ kind: 'first' }] });
      expect(admin.current).not.toBeNull();
    });
  });

  describe('A troca (RN07)', () => {
    it('RN07 e RN14 - os avisos com o cancelar às duas pessoas; confirmada, vale 48 h depois, e a rotina grava', async () => {
      const c = await couple();
      const old = await withKey(c);
      const next = emailKey('nova');

      await ask(c, c.ana.cookie, next).expect(201);

      for (const [to, subject] of [
        [c.ana.email, SUBJECT.change],
        [c.marcos.email, 'Pedido de troca da chave Pix'],
      ])
        expect((await mail(to, subject)).text).toMatch(/cancelar-troca-pix#t=[\w-]+(?!&p)/);
      const { token } = await confirmToken(c.ana.email, SUBJECT.change);
      const confirmed = await confirm(c, c.ana.cookie, token).expect(200);

      expect(confirmed.body.status).toBe('pending_activation');
      expect(Math.abs(Date.parse(confirmed.body.activeFrom) - Date.now() - 48 * HOUR)).toBeLessThan(
        MINUTE,
      );
      for (const person of [c.ana, c.marcos]) {
        const { text } = await mail(person.email, 'Troca da chave Pix confirmada');
        expect(text).toContain(`A nova chave Pix ${masked(next.key)}`);
        expect(text).toContain('vale a partir de');
        expect(text).toContain('Cancelar a troca: ');
      }
      const during = await read(c.weddingId, c.ana.cookie);
      expect(during.body).toMatchObject({
        current: { keyMasked: masked(old.key) },
        pending: { status: 'pending_activation', keyMasked: masked(next.key) },
        changeInProgressUntil: confirmed.body.activeFrom,
      });

      const activate = worker.get(ActivateWeddingPixKeys);
      expect(await activate.execute({ now: new Date(), weddingId: c.weddingId })).toEqual({
        activated: 0,
      });
      expect(
        await activate.execute({
          now: new Date(Date.parse(confirmed.body.activeFrom)),
          weddingId: c.weddingId,
        }),
      ).toEqual({ activated: 1 });

      expect((await rows(c.weddingId)).map((row) => row.status)).toEqual(['replaced', 'active']);
      // Quando a troca sai de pendente, todos os links de cancelar morrem.
      expect(
        await db.pixKeyCancelToken.count({ where: { weddingId: c.weddingId, usedAt: null } }),
      ).toBe(0);
    });

    it('RN07 - uma pendência por vez: a outra pessoa recebe PIX_KEY_CHANGE_PENDING, esperando o link ou em carência', async () => {
      const c = await couple();
      await withKey(c);
      await ask(c, c.ana.cookie, emailKey('nova')).expect(201);

      const waiting = await ask(c, c.marcos.cookie, emailKey('outra')).expect(409);

      expect(waiting.body).toMatchObject({ error: 'PIX_KEY_CHANGE_PENDING', activeFrom: null });
      const { token } = await confirmToken(c.ana.email, SUBJECT.change);
      const confirmed = await confirm(c, c.ana.cookie, token).expect(200);
      for (const person of [c.ana, c.marcos]) {
        const inGrace = await ask(c, person.cookie, emailKey('outra')).expect(409);
        expect(inGrace.body.activeFrom).toBe(confirmed.body.activeFrom);
      }
      const holder = await askHolder(c, c.ana.cookie, { holderName: 'Ana', city: 'Valinhos' });
      expect(holder.body.error).toBe('PIX_KEY_CHANGE_PENDING');
    });

    it('RN07 - dois pedidos ao mesmo tempo: um 201 e o outro PIX_KEY_CHANGE_PENDING', async () => {
      const c = await couple();
      await withKey(c);

      const answers = await Promise.all(
        [c.ana, c.marcos].map((person) => ask(c, person.cookie, emailKey('nova'))),
      );

      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(answers.find((answer) => answer.status === 409)!.body.error).toBe(
        'PIX_KEY_CHANGE_PENDING',
      );
    });

    it('RN07 e RN15 - quem pediu corrige o pedido: o link anterior morre; o vencido não trava nem aparece', async () => {
      const c = await couple();
      await ask(c, c.ana.cookie).expect(201);
      const first = await confirmToken(c.ana.email, SUBJECT.first);
      await ask(c, c.ana.cookie).expect(201);
      const second = await confirmToken(c.ana.email, SUBJECT.first, 2);
      expect(second.token).not.toBe(first.token);

      expect((await confirm(c, c.ana.cookie, first.token).expect(404)).body.error).toBe(
        'PIX_KEY_NOT_FOUND',
      );

      // O segundo vence: o link dá 410, Marcos pede, e o vencido some do histórico.
      await db.pixKey.updateMany({
        where: { weddingId: c.weddingId, status: 'pending_confirmation' },
        data: { confirmExpiresAt: ago(MINUTE) },
      });
      expect((await confirm(c, c.ana.cookie, second.token).expect(410)).body.error).toBe(
        'PIX_KEY_LINK_EXPIRED',
      );
      await ask(c, c.marcos.cookie).expect(201);
      const screen = await read(c.weddingId, c.ana.cookie);
      expect(
        (screen.body.history as { requestedByName: string; cancelReason: string | null }[]).map(
          (item) => [item.requestedByName, item.cancelReason],
        ),
      ).toEqual([
        ['Marcos Rocha', null],
        ['Ana Beatriz Moreira', 'user'],
      ]);
    });

    it('RN07 - o link só confirma na sessão de quem pediu', async () => {
      const c = await couple();
      await ask(c, c.ana.cookie).expect(201);
      const { token } = await confirmToken(c.ana.email, SUBJECT.first);

      expect((await confirm(c, c.marcos.cookie, token).expect(404)).body.error).toBe(
        'PIX_KEY_NOT_FOUND',
      );
      // Sem novo login: a sessão antiga de quem pediu confirma.
      await db.session.updateMany({
        where: { userId: c.ana.userId },
        data: { authenticatedAt: ago(2 * HOUR) },
      });
      await confirm(c, c.ana.cookie, token).expect(200);
    });

    it('RN07 - o 6º pedido na hora, somando as duas pessoas e o nome, recebe 429', async () => {
      const c = await couple();
      await withKey(c);
      // Marcos pede e cancela: o pedido dele entra na mesma conta que os de Ana.
      const fromMarcos = await ask(c, c.marcos.cookie, emailKey('nova')).expect(201);
      await http()
        .delete(`${base(c.weddingId)}/${fromMarcos.body.id}`)
        .set('Cookie', c.marcos.cookie)
        .set('Origin', APP_ORIGIN)
        .expect(204);
      for (let request = 0; request < 3; request++)
        await ask(c, c.ana.cookie, emailKey('nova')).expect(201);

      const refused = await askHolder(c, c.ana.cookie, { holderName: 'Ana', city: 'Valinhos' });

      expect(refused.status).toBe(429);
      expect(refused.body.error).toBe('RATE_LIMITED');
      // Uma hora depois, volta a aceitar.
      await db.pixKey.updateMany({
        where: { weddingId: c.weddingId },
        data: { createdAt: ago(2 * HOUR) },
      });
      await ask(c, c.ana.cookie, emailKey('nova')).expect(201);
    });
  });

  it('Conta RN11 - quem pediu com a conta excluída vem sem nome nem e-mail e com a marca, no casal e no Admin', async () => {
    const c = await couple();
    await withChange(c);
    await markAccountDeleted({ db, userId: c.ana.userId });

    const screen = await read(c.weddingId, c.marcos.cookie);

    expect(screen.body.pending.requestedBy).toEqual({
      firstName: null,
      emailMasked: null,
      isMe: false,
      accountDeleted: true,
    });
    const gone = { requestedByName: null, requestedByNameAccountDeleted: true };
    expect(screen.body.history).toEqual([
      expect.objectContaining(gone),
      expect.objectContaining(gone),
    ]);
    const admin = await staffUser({ app, role: 'admin' });
    const general = await http()
      .get(`/v1/admin/weddings/${c.weddingId}`)
      .set('Cookie', admin.cookie)
      .expect(200);
    expect(general.body.general.pixKey.history[0]).toMatchObject(gone);
  });

  describe('Os dados, ao gravar (RN02)', () => {
    const fieldsOf = (body: { errors: { path: string }[] }) => body.errors.map((e) => e.path);

    it.each([
      ['nome sem letra latina', { holderName: '♥♥' }, 'holderName'],
      ['nome com 81 caracteres', { holderName: 'a'.repeat(81) }, 'holderName'],
      ['cidade vazia', { city: ' ' }, 'city'],
      ['cidade com 61 caracteres', { city: 'a'.repeat(61) }, 'city'],
    ])('RN02 - %s: 400 no pedido e na mudança de nome, sem gravar', async (_, wrong, field) => {
      const c = await couple();
      await withKey(c);
      const data = { ...emailKey('nova'), ...wrong };

      expect(fieldsOf((await ask(c, c.ana.cookie, data).expect(400)).body)).toEqual([field]);
      expect(
        fieldsOf(
          (
            await askHolder(c, c.ana.cookie, {
              holderName: data.holderName,
              city: data.city,
            }).expect(400)
          ).body,
        ),
      ).toEqual([field]);
      expect(await rows(c.weddingId)).toHaveLength(1);
    });

    it('RN02 - a chave fora do formato do tipo: 400 no campo, sem a chave na resposta', async () => {
      const c = await couple();

      const refused = await ask(c, c.ana.cookie, { ...emailKey(), key: 'sem-arroba' }).expect(400);

      expect(fieldsOf(refused.body)).toEqual(['key']);
      expect(JSON.stringify(refused.body)).not.toContain('sem-arroba');
      expect(await rows(c.weddingId)).toEqual([]);
    });
  });

  describe('Só o nome ou a cidade (RN08)', () => {
    it('RN08 - vale na confirmação, com a mesma chave, entra no histórico e o e-mail não cancela sem login', async () => {
      const c = await couple();
      const data = await withKey(c);

      const asked = await askHolder(c, c.ana.cookie, {
        holderName: 'Ana Beatriz Rocha',
        city: 'Valinhos',
      }).expect(201);
      expect(asked.body.kind).toBe('holder');
      const other = await mail(c.marcos.email, 'Pedido de mudança na chave Pix');
      expect(other.text).toContain('para Ana Beatriz Rocha · Valinhos. A chave não muda.');
      const { token } = await confirmToken(c.ana.email, SUBJECT.holder);
      const confirmed = await confirm(c, c.ana.cookie, token).expect(200);

      expect(confirmed.body.status).toBe('active');
      const screen = await read(c.weddingId, c.ana.cookie);
      expect(screen.body.current).toMatchObject({
        keyMasked: masked(data.key),
        holderName: 'Ana Beatriz Rocha',
        city: 'Valinhos',
      });
      expect(screen.body.history[0]).toMatchObject({
        kind: 'holder',
        status: 'active',
        previousKeyMasked: masked(data.key),
      });
      const [previous, current] = await rows(c.weddingId);
      expect([previous.status, current.status]).toEqual(['replaced', 'active']);
      expect(current).toMatchObject({
        keyEncrypted: previous.keyEncrypted,
        keyHash: previous.keyHash,
        activeFrom: current.confirmedAt,
      });
      for (const person of [c.ana, c.marcos]) {
        const { text } = await mail(person.email, 'Nome ou cidade da chave Pix mudou');
        expect(text).not.toContain('cancelar-troca-pix');
      }
      expect((await mail(c.ana.email, SUBJECT.holder)).text).not.toContain('cancelar-troca-pix');
      expect(await db.pixKeyCancelToken.count({ where: { pixKeyId: current.id } })).toBe(0);
    });

    it('RN07 e RN08 - a mesma chave com outro nome vira mudança de nome; sem chave ativa, o nome dá 404', async () => {
      const c = await couple();
      expect(
        (await askHolder(c, c.ana.cookie, { holderName: 'Ana', city: 'Campinas' }).expect(404)).body
          .error,
      ).toBe('PIX_KEY_NOT_FOUND');
      const data = await withKey(c);

      const asked = await ask(c, c.ana.cookie, {
        ...data,
        key: ` ${data.key.toUpperCase()} `,
        holderName: 'Ana B. Moreira',
      }).expect(201);

      expect(asked.body.kind).toBe('holder');
    });
  });

  describe('Novo login e trava de 48 h (RN05; decisões 381(7), 382(2) e 383(2))', () => {
    it('RN05 - pedir e mudar o nome exigem sessão recente', async () => {
      const c = await couple();
      await withKey(c);
      await db.session.updateMany({
        where: { userId: c.ana.userId },
        data: { authenticatedAt: ago(2 * HOUR) },
      });

      for (const send of [
        () => ask(c, c.ana.cookie),
        () => askHolder(c, c.ana.cookie, { holderName: 'Ana', city: 'Campinas' }),
      ])
        expect((await send().expect(403)).body.error).toBe('REAUTH_REQUIRED');
    });

    it('RN05 - o e-mail de acesso de qualquer pessoa dona trocado há menos de 48 h trava as três operações', async () => {
      const c = await couple();
      const changedAt = ago(10 * HOUR);
      await db.user.update({
        where: { id: c.marcos.userId },
        data: { accessEmailChangedAt: changedAt },
      });
      await db.user.update({
        where: { id: c.ana.userId },
        data: { accessEmailChangedAt: ago(30 * HOUR) },
      });
      const locked = {
        error: 'RECENT_ACCESS_CHANGE',
        cause: 'access_email',
        availableAt: new Date(changedAt.getTime() + 48 * HOUR).toISOString(),
      };

      expect((await ask(c, c.ana.cookie).expect(409)).body).toMatchObject(locked);
      const screen = await read(c.weddingId, c.ana.cookie);
      expect(screen.body).toMatchObject({
        recentAccessChangeUntil: locked.availableAt,
        recentAccessChangeCause: 'access_email',
      });
      expect(await rows(c.weddingId)).toEqual([]);
    });

    it('RN05 - com a chave ativa, o e-mail de acesso trocado trava também a troca e o nome', async () => {
      const c = await couple();
      await withKey(c);
      const changedAt = ago(10 * HOUR);
      await db.user.update({
        where: { id: c.marcos.userId },
        data: { accessEmailChangedAt: changedAt },
      });
      const locked = {
        error: 'RECENT_ACCESS_CHANGE',
        cause: 'access_email',
        availableAt: new Date(changedAt.getTime() + 48 * HOUR).toISOString(),
      };

      expect((await ask(c, c.ana.cookie, emailKey('nova')).expect(409)).body).toMatchObject(locked);
      expect(
        (await askHolder(c, c.ana.cookie, { holderName: 'Ana', city: 'Valinhos' }).expect(409))
          .body,
      ).toMatchObject(locked);
      expect(await rows(c.weddingId)).toHaveLength(1);
    });

    it('RN05 - a trava é relida na confirmação', async () => {
      const c = await couple();
      await ask(c, c.ana.cookie).expect(201);
      const { token } = await confirmToken(c.ana.email, SUBJECT.first);
      await db.user.update({
        where: { id: c.marcos.userId },
        data: { accessEmailChangedAt: new Date() },
      });

      expect((await confirm(c, c.ana.cookie, token).expect(409)).body.error).toBe(
        'RECENT_ACCESS_CHANGE',
      );
      expect((await rows(c.weddingId))[0].status).toBe('pending_confirmation');
    });

    it('decisão 383(2) - a entrada da segunda pessoa do casal não trava a primeira chave, mas trava a troca e o nome', async () => {
      const c = await couple({ owners: 1 });
      const joinedAt = ago(HOUR);
      await db.membership.create({
        data: {
          weddingId: c.weddingId,
          userId: c.marcos.userId,
          role: 'owner',
          createdAt: joinedAt,
        },
      });
      const screen = await read(c.weddingId, c.ana.cookie);
      expect(screen.body.recentAccessChangeUntil).toBeNull();
      await withKey(c);

      const locked = {
        error: 'RECENT_ACCESS_CHANGE',
        cause: 'owners',
        availableAt: new Date(joinedAt.getTime() + 48 * HOUR).toISOString(),
      };
      expect((await ask(c, c.ana.cookie, emailKey('nova')).expect(409)).body).toMatchObject(locked);
      expect(
        (await askHolder(c, c.ana.cookie, { holderName: 'Ana', city: 'Campinas' }).expect(409))
          .body,
      ).toMatchObject(locked);
      expect((await read(c.weddingId, c.ana.cookie)).body.recentAccessChangeCause).toBe('owners');
    });

    it('decisão 381(7) - a saída de uma pessoa dona trava a troca; a entrada de quem criou e a da colaboradora, não', async () => {
      // Quem criou o casamento há 1 hora, sozinha, com a colaboradora: sem trava.
      const alone = await couple({ owners: 1 });
      await db.membership.updateMany({
        where: { weddingId: alone.weddingId },
        data: { createdAt: ago(HOUR) },
      });
      await withKey(alone);
      await ask(alone, alone.ana.cookie, emailKey('nova')).expect(201);

      const c = await couple();
      await withKey(c);
      await db.membership.updateMany({
        where: { weddingId: c.weddingId, userId: c.marcos.userId },
        data: { removedAt: ago(47 * HOUR) },
      });
      expect((await ask(c, c.ana.cookie, emailKey('nova')).expect(409)).body.cause).toBe('owners');
      await db.membership.updateMany({
        where: { weddingId: c.weddingId, userId: c.marcos.userId },
        data: { removedAt: ago(49 * HOUR) },
      });
      await ask(c, c.ana.cookie, emailKey('nova')).expect(201);
    });
  });

  describe('Alertas (RN13)', () => {
    const alerts = (weddingId: string) =>
      db.alert.findMany({ where: { weddingId }, orderBy: { createdAt: 'asc' } });

    it('RN13 - a 3ª troca confirmada em 24 h abre o alerta de várias trocas, mesmo com uma cancelada depois', async () => {
      const c = await couple();
      await withKey(c);
      for (let change = 1; change <= 3; change++) {
        await ask(c, c.ana.cookie, emailKey(`troca${change}`)).expect(201);
        const { token } = await confirmToken(c.ana.email, SUBJECT.change, change);
        await confirm(c, c.ana.cookie, token).expect(200);
        if (change < 3) {
          expect(await alerts(c.weddingId)).toEqual([]);
          await db.pixKey.updateMany({
            where: { weddingId: c.weddingId, status: 'pending_activation' },
            data: { status: 'canceled', canceledAt: new Date(), cancelReason: 'user' },
          });
        }
      }

      expect(await alerts(c.weddingId)).toEqual([
        expect.objectContaining({
          type: 'pix_key_churn',
          entityType: 'wedding',
          entityId: c.weddingId,
          data: { changes: 3 },
        }),
      ]);
    });

    it('RN13 - a mesma chave em outro casamento ou num indicador abre o alerta, sem a chave nem o hash, e vale', async () => {
      const first = await couple();
      const data = await withKey(first);
      expect(await alerts(first.weddingId)).toEqual([]);

      const second = await couple();
      await withKey(second, data);

      const [alert] = await alerts(second.weddingId);
      expect(alert).toMatchObject({
        type: 'pix_key_shared',
        data: { source: 'wedding', otherWeddingId: first.weddingId },
      });
      const { keyHash } = (await rows(second.weddingId))[0];
      expect(JSON.stringify(alert)).not.toContain(data.key);
      expect(JSON.stringify(alert)).not.toContain(keyHash);

      // O mesmo hash numa chave de indicador.
      const third = await couple();
      const other = emailKey('juliana');
      await ask(third, third.ana.cookie, other).expect(201);
      const [pending] = await rows(third.weddingId);
      const referrer = await db.referrer.create({
        data: {
          userId: third.juliana.userId,
          kind: 'planner',
          referralCode: `ref-${randomUUID()}`,
          ratePercent: 20,
        },
      });
      await db.referrerPixKey.create({
        data: {
          referrerId: referrer.id,
          keyType: 'email',
          keyEncrypted: 'cifrado',
          keyHash: pending.keyHash,
          keyMasked: masked(other.key),
          status: 'active',
        },
      });
      const { token } = await confirmToken(third.ana.email, SUBJECT.first);
      await confirm(third, third.ana.cookie, token).expect(200);

      expect(await alerts(third.weddingId)).toEqual([
        expect.objectContaining({
          type: 'pix_key_shared',
          data: { source: 'referrer', referrerId: referrer.id },
        }),
      ]);
    });
  });

  describe('Estados do casamento (RN19)', () => {
    it('RN19 - bloqueado e exclusão agendada recusam pedir e confirmar, e a leitura continua', async () => {
      const c = await couple();
      await ask(c, c.ana.cookie).expect(201);
      const { token } = await confirmToken(c.ana.email, SUBJECT.first);

      for (const [data, status, error] of [
        [{ blockedAt: new Date() }, 403, 'WEDDING_BLOCKED'],
        [
          { blockedAt: null, deletionScheduledFor: new Date('2027-01-10') },
          409,
          'WEDDING_DELETION_SCHEDULED',
        ],
      ] as const) {
        await db.wedding.update({ where: { id: c.weddingId }, data });
        for (const send of [() => ask(c, c.ana.cookie), () => confirm(c, c.ana.cookie, token)])
          expect((await send().expect(status)).body.error).toBe(error);
        await read(c.weddingId, c.ana.cookie);
      }
    });

    it('RN05 - a sessão nova da mesma pessoa também pede e confirma', async () => {
      const c = await couple();
      const cookie = await openSession({ app, userId: c.ana.userId });

      await ask(c, cookie).expect(201);
    });
  });
});
