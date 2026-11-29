import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PixKeyDropNotices } from '@/modules/gifts/application/pix-key/pix-key-drop-notices.service';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms: number) => new Date(Date.now() - ms);

function emailKey(prefix = 'ana') {
  const key = `${prefix}.${randomUUID().slice(0, 8)}@gmail.com`;
  return { keyType: 'email', key, holderName: 'Ana Beatriz Moreira', city: 'Campinas' };
}

const SUBJECT = {
  first: 'Confirme a chave Pix dos presentes',
  change: 'Confirme a troca da chave Pix',
  changeDropped: 'Troca da chave Pix cancelada',
  firstDropped: 'Cadastro da chave Pix cancelado',
  holderDropped: 'Mudança na chave Pix cancelada',
};
const REASON = {
  blocked: 'O site de vocês foi bloqueado.',
  deletion: 'A exclusão do casamento foi agendada.',
  requester: 'Quem fez o pedido não está mais no casamento no Kore.',
  accessEmail: 'O suporte trocou o e-mail de acesso de uma das pessoas do casal.',
};

/**
 * Quando o pedido da chave Pix do casal cai sozinho (Chave Pix do casal RN11,
 * RN14, RN18 e RN19; Casamento bloqueado RN06; decisões 375, T5, 379 e 389).
 */
describe('Chave Pix do casal: o pedido que cai sozinho (banco real)', () => {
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
  const post = (url: string, cookie: string, body: object = {}) =>
    http().post(url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  const ask = async (c: Couple, body: object = emailKey()) =>
    (await post(base(c.weddingId), c.ana.cookie, body).expect(201)).body as { id: string };

  async function textOf(to: string, subject: string, count = 1) {
    const [latest] = await waitForInbox({ to, subject, count });
    return messageText({ id: latest.ID });
  }
  async function confirm(c: Couple, subject: string) {
    const text = await textOf(c.ana.email, subject);
    const token = /chave-pix\/confirmar#w=[\w-]+&t=([\w-]+)/.exec(text)![1];
    await post(`${base(c.weddingId)}/confirm`, c.ana.cookie, { token }).expect(200);
  }
  /** O casamento com a chave ativa e uma troca confirmada, em carência, pedida por Ana. */
  async function withChange() {
    const c = await couple();
    const first = await ask(c);
    await confirm(c, SUBJECT.first);
    const change = await ask(c, emailKey('nova'));
    await confirm(c, SUBJECT.change);
    return { c, activeId: first.id, changeId: change.id };
  }

  const key = (id: string) => db.pixKey.findUniqueOrThrow({ where: { id } });
  const dropNotices = (weddingId: string) =>
    db.pixKeyNotice.findMany({ where: { weddingId, kind: 'system_canceled' } });
  const dropLogs = async (weddingId: string) =>
    (await db.applicationLog.findMany({ where: { weddingId, action: 'pix_key.canceled' } })).map(
      ({ actorKind, actorUserId, entityId, data }) => ({
        actorKind,
        actorUserId,
        entityId,
        data,
      }),
    );
  const dropped = (entityId: string, reason: string, kind: string) => ({
    actorKind: 'system',
    actorUserId: null,
    entityId,
    data: expect.objectContaining({ reason, kind }),
  });

  async function block(weddingId: string, status = 200) {
    const admin = await staffUser({ app, role: 'admin' });
    await post(`/v1/admin/weddings/${weddingId}/block`, admin.cookie, {
      reason: 'Denúncia de conteúdo impróprio.',
    }).expect(status);
  }
  const scheduleDeletion = (c: Couple) =>
    post(`/v1/weddings/${c.weddingId}/deletion`, c.marcos.cookie, {
      confirmName: 'Ana & Marcos',
    });
  async function leave(c: Couple, person: Couple['ana'], status = 204) {
    const membership = await db.membership.findFirstOrThrow({
      where: { weddingId: c.weddingId, userId: person.userId, removedAt: null },
    });
    await http()
      .delete(`/v1/weddings/${c.weddingId}/memberships/${membership.id}`)
      .set('Cookie', person.cookie)
      .set('Origin', APP_ORIGIN)
      .expect(status);
  }
  async function changeAccessEmail({
    weddingId,
    userId,
    newEmail,
    status = 200,
  }: {
    weddingId: string;
    userId: string;
    newEmail: string;
    status?: number;
  }) {
    const admin = await staffUser({ app, role: 'admin' });
    await http()
      .put(`/v1/admin/weddings/${weddingId}/access-email`)
      .set('Cookie', admin.cookie)
      .set('Origin', APP_ORIGIN)
      .send({
        userId,
        newEmail,
        checks: { eventDateAndCity: true, partnerName: true },
        reason: 'Casal perdeu o acesso ao e-mail antigo.',
      })
      .expect(status);
  }

  it('RN11 e RN19 - o bloqueio cancela a troca em carência, avisa as duas pessoas e a chave antiga continua depois do desbloqueio', async () => {
    const { c, activeId, changeId } = await withChange();

    await block(c.weddingId);

    expect(await key(changeId)).toMatchObject({
      status: 'canceled',
      cancelReason: 'blocked',
      canceledByUserId: null,
    });
    expect(await db.pixKeyCancelToken.count({ where: { pixKeyId: changeId, usedAt: null } })).toBe(
      0,
    );
    expect(await dropLogs(c.weddingId)).toEqual([dropped(changeId, 'blocked', 'change')]);
    for (const person of [c.ana, c.marcos]) {
      const text = await textOf(person.email, SUBJECT.changeDropped);
      expect(text).toContain(REASON.blocked);
      expect(text).toContain(
        'Por isso, a troca da chave Pix foi cancelada. A chave atual continua valendo.',
      );
      expect(text).toContain('Se tiver dúvidas sobre o motivo, escreva para suporte@kore.com.br.');
    }
    // A queda pelo sistema não é um cancelamento suspeito: sem alerta da chave.
    expect(
      await db.alert.count({
        where: { weddingId: c.weddingId, type: 'pix_key_change_canceled' },
      }),
    ).toBe(0);

    const admin = await staffUser({ app, role: 'admin' });
    await post(`/v1/admin/weddings/${c.weddingId}/unblock`, admin.cookie, {
      reason: 'Conteúdo corrigido pelo casal.',
    }).expect(200);
    const screen = await http().get(base(c.weddingId)).set('Cookie', c.ana.cookie).expect(200);
    expect(screen.body).toMatchObject({ pending: null, changeInProgressUntil: null });
    expect((await key(activeId)).status).toBe('active');
  });

  it('RN11 - a exclusão agendada cancela o cadastro que espera o link, com o e-mail do cadastro', async () => {
    const c = await couple();
    const { id } = await ask(c);

    await scheduleDeletion(c).expect(202);

    expect(await key(id)).toMatchObject({ status: 'canceled', cancelReason: 'deletion_scheduled' });
    expect(await dropLogs(c.weddingId)).toEqual([dropped(id, 'deletion_scheduled', 'first')]);
    for (const person of [c.ana, c.marcos]) {
      const text = await textOf(person.email, SUBJECT.firstDropped);
      expect(text).toContain(REASON.deletion);
      expect(text).toContain('Por isso, o cadastro da chave Pix foi cancelado.');
    }
    // Pedir a exclusão de novo devolve a mesma data e não repete o aviso.
    await scheduleDeletion(c).expect(202);
    expect(await dropNotices(c.weddingId)).toHaveLength(2);
  });

  it('RN11 - a mudança de nome também cai, e o nome e a cidade atuais continuam', async () => {
    const c = await couple();
    await ask(c);
    await confirm(c, SUBJECT.first);
    const { id } = (
      await post(`${base(c.weddingId)}/holder`, c.ana.cookie, {
        holderName: 'Ana B. Moreira',
        city: 'Valinhos',
      }).expect(201)
    ).body as { id: string };

    await block(c.weddingId);

    expect(await key(id)).toMatchObject({ status: 'canceled', cancelReason: 'blocked' });
    expect(await textOf(c.marcos.email, SUBJECT.holderDropped)).toContain(
      'Por isso, a mudança foi cancelada. O nome e a cidade atuais continuam.',
    );
  });

  it('RN07 e RN11 - a troca que já vale e o link vencido não caem, e ninguém recebe aviso', async () => {
    const { c, changeId } = await withChange();
    await db.pixKey.update({ where: { id: changeId }, data: { activeFrom: ago(MINUTE) } });
    const other = await couple();
    const expired = await ask(other);
    await db.pixKey.update({ where: { id: expired.id }, data: { confirmExpiresAt: ago(MINUTE) } });

    await block(c.weddingId);
    await block(other.weddingId);

    expect((await key(changeId)).status).toBe('active');
    expect((await key(expired.id)).status).toBe('pending_confirmation');
    for (const weddingId of [c.weddingId, other.weddingId]) {
      expect(await dropNotices(weddingId)).toEqual([]);
      expect(await dropLogs(weddingId)).toEqual([]);
    }
  });

  it('RN11 e RN14 - quem pediu sai do casamento: o pedido cai e só quem fica recebe o aviso', async () => {
    const { c, changeId } = await withChange();

    await leave(c, c.ana);

    expect(await key(changeId)).toMatchObject({
      status: 'canceled',
      cancelReason: 'requester_removed',
      canceledByUserId: null,
    });
    expect(await dropLogs(c.weddingId)).toEqual([dropped(changeId, 'requester_removed', 'change')]);
    const text = await textOf(c.marcos.email, SUBJECT.changeDropped);
    expect(text).toContain(REASON.requester);
    expect((await dropNotices(c.weddingId)).map((row) => row.recipientUserId)).toEqual([
      c.marcos.userId,
    ]);
    const mine = await inbox({ to: c.ana.email });
    expect(mine.map((message) => message.Subject)).not.toContain(SUBJECT.changeDropped);
  });

  it('RN11 - a saída de quem não pediu deixa o pedido de pé', async () => {
    const { c, changeId } = await withChange();

    await leave(c, c.marcos);

    expect((await key(changeId)).status).toBe('pending_activation');
    expect(await dropNotices(c.weddingId)).toEqual([]);
  });

  it('RN05 e RN11 - a troca do e-mail de acesso de uma pessoa dona derruba o pedido em todos os casamentos dela', async () => {
    const c = await couple();
    const here = await ask(c);
    // Marcos é dono também de outro casamento, com um cadastro pedido por ele.
    const bia = await signedInUser({ app, name: 'Bia Lima' });
    const { weddingId: second } = await seedWedding({ db, ownerId: bia.userId });
    await db.membership.create({
      data: { weddingId: second, userId: c.marcos.userId, role: 'owner' },
    });
    const there = (await post(base(second), c.marcos.cookie, emailKey('marcos')).expect(201))
      .body as { id: string };
    // O casamento em que ele não é dono fica como está.
    const unrelated = await couple();
    const untouched = await ask(unrelated);
    const newEmail = `marcos.novo.${randomUUID()}@gmail.com`;

    await changeAccessEmail({ weddingId: c.weddingId, userId: c.marcos.userId, newEmail });

    for (const id of [here.id, there.id])
      expect(await key(id)).toMatchObject({
        status: 'canceled',
        cancelReason: 'access_email_changed',
      });
    expect((await key(untouched.id)).status).toBe('pending_confirmation');
    expect(await dropLogs(second)).toEqual([dropped(there.id, 'access_email_changed', 'first')]);
    // Um aviso por casamento; o dele vai ao endereço novo, nunca ao antigo.
    await waitForInbox({ to: newEmail, subject: SUBJECT.firstDropped, count: 2 });
    expect(await textOf(c.ana.email, SUBJECT.firstDropped)).toContain(REASON.accessEmail);
    await waitForInbox({ to: bia.email, subject: SUBJECT.firstDropped });
    const old = await inbox({ to: c.marcos.email });
    expect(old.map((message) => message.Subject)).not.toContain(SUBJECT.firstDropped);
  });

  it('decisão 389 - sem o aviso, a mudança que derruba o pedido não vale: bloqueio, saída e troca de e-mail desfeitos', async () => {
    const { c, changeId } = await withChange();
    const seal = jest.spyOn(app.get(PixKeyDropNotices), 'seal');
    const fail = () => seal.mockRejectedValueOnce(new Error('sem a mensagem'));

    fail();
    await block(c.weddingId, 500);
    fail();
    await leave(c, c.ana, 500);
    fail();
    await changeAccessEmail({
      weddingId: c.weddingId,
      userId: c.marcos.userId,
      newEmail: `x.${randomUUID()}@gmail.com`,
      status: 500,
    });
    seal.mockRestore();

    expect((await key(changeId)).status).toBe('pending_activation');
    const wedding = await db.wedding.findUniqueOrThrow({ where: { id: c.weddingId } });
    expect(wedding.blockedAt).toBeNull();
    expect(
      await db.membership.count({
        where: { weddingId: c.weddingId, userId: c.ana.userId, removedAt: null },
      }),
    ).toBe(1);
    const marcos = await db.user.findUniqueOrThrow({ where: { id: c.marcos.userId } });
    expect(marcos.email).toBe(c.marcos.email);
    expect(await dropLogs(c.weddingId)).toEqual([]);
  });
});
