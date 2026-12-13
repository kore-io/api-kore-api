import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import request from 'supertest';
import { PurgeOwnerlessWeddings } from '@/modules/access/application/weddings/purge-ownerless-weddings.use-case';
import {
  SESSION_TOKENS,
  type SessionTokens,
} from '@/modules/access/application/ports/session-token.port';
import {
  USER_ACCOUNTS,
  type UserAccounts,
} from '@/modules/access/application/ports/user-accounts.port';
import { PurgeRetainedWeddings } from '@/modules/billing/application/wedding-lifecycle/purge-retained-weddings.use-case';
import {
  ACCOUNT_DELETION_MAILER,
  type AccountDeletionMailer,
} from '@/modules/billing/application/ports/account-deletion-mailer.port';
import { addDays, addMonths } from '@/modules/billing/domain/payments/pricing';
import { LocalGatewayStore } from '@/modules/billing/infrastructure/backoffice/local-gateway/local-gateway.store';
import { phraseDay } from '@/modules/billing/infrastructure/mail/templates/account-deletion.email';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import { expectStatus, payForExtension, publishByPayment } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { seedReferrerWedding, seedWedding } from '../support/factories/weddings';
import { writeBetweenReads } from '../support/harness/write-between-reads';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';

const ORIGIN = 'http://localhost:5173';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const ip = () => `198.52.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

const SUBJECT = {
  requested: 'Recebemos o pedido para excluir sua conta',
  otherOwner: (name: string) => `${name} pediu para excluir a conta`,
  secondRequest: 'Agora o casamento também será excluído',
};

/** As rotas congeladas nos 7 dias (Conta RN09): a lista que o OpenAPI tem de repetir. */
const FROZEN = [
  'POST /v1/me/data-export',
  'POST /v1/me/email-change',
  'POST /v1/me/email-change/confirm',
  'POST /v1/me/referrer/payouts',
  'POST /v1/me/referrer/pix-keys',
  'POST /v1/me/referrer/pix-keys/confirm',
  'POST /v1/weddings/{weddingId}/access-invitations',
  'POST /v1/weddings/{weddingId}/event-staff',
  'POST /v1/weddings/{weddingId}/event-staff/{id}/resend',
  'POST /v1/weddings/{weddingId}/payments',
  'POST /v1/weddings/{weddingId}/pix-key',
  'POST /v1/weddings/{weddingId}/pix-key/confirm',
  'POST /v1/weddings/{weddingId}/pix-key/holder',
];

/**
 * Pedir e cancelar a exclusão da conta, a prévia, o congelamento e o site fora
 * do ar (Conta RN08, RN09, RN14 e RN17; decisões 471 e 484).
 */
describe('Conta: excluir a conta, pedido e cancelar (Conta RN08, RN09, RN14, RN17; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  /** O dono das tabelas: só para simular o que só um job faz e envelhecer linhas. */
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
  const send = (method: 'post' | 'put' | 'patch', url: string, cookie: string, body?: object) =>
    http()
      [method](url)
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip())
      .set('Cookie', cookie)
      .send(body);
  const ask = (cookie: string, email: string) => send('post', '/v1/me/deletion', cookie, { email });
  const cancel = (cookie: string) => send('post', '/v1/me/deletion/cancel', cookie);
  const preview = (cookie: string) => http().get('/v1/me/deletion-preview').set('Cookie', cookie);
  const me = (cookie: string) => http().get('/v1/me').set('Cookie', cookie);
  const wedding = (id: string) => db.wedding.findUniqueOrThrow({ where: { id } });
  const siteState = async (weddingId: string) =>
    (
      await db.$queryRaw<{ state: string }[]>`
        SELECT wedding_site_state(${weddingId}::uuid) AS state`
    )[0].state;
  const recent = (userId: string) =>
    db.session.updateMany({ where: { userId }, data: { authenticatedAt: new Date() } });
  const old = (userId: string) =>
    db.session.updateMany({
      where: { userId },
      data: { authenticatedAt: new Date(Date.now() - HOUR) },
    });
  const dayOf = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

  const phrase = (day: string) => phraseDay({ day, now: new Date() });

  /** Um pagamento de hoje, com o prazo de desistir aberto; ou já em reembolso ou contestado. */
  async function seedPaidPayment({
    weddingId,
    ownerId,
    status = 'paid',
  }: {
    weddingId: string;
    ownerId: string;
    status?: 'paid' | 'refund_requested' | 'disputed';
  }) {
    const id = randomUUID();
    await db.payment.create({
      data: {
        id,
        weddingId,
        kind: 'publication',
        status,
        ...(status === 'refund_requested'
          ? { refundOrigin: 'couple' as const, refundRequestedAt: new Date() }
          : {}),
        method: 'card',
        installments: 1,
        priceVersion: '2026-11',
        periodStart: new Date('2027-01-01T00:00:00Z'),
        periodEnd: new Date('2027-04-01T00:00:00Z'),
        monthsCovered: 3,
        activationListCents: 0,
        monthlyListCents: 2900,
        amountCents: 8700,
        gateway: 'local',
        externalReference: id,
        gatewayPaymentId: `gw-${id}`,
        gatewayChargedCents: 8700,
        payerName: 'Ana Beatriz Moreira',
        payerTaxIdHash: `hash-${id}`,
        payerTaxIdHashVersion: 1,
        payerTaxIdLast4: '4725',
        idempotencyKey: randomUUID(),
        requestHash: 'x',
        createdByUserId: ownerId,
        paidAt: new Date(),
        appliedAt: new Date(),
        cardLast4: '4242',
      },
    });
    return id;
  }

  /** Ana, única dona de um casamento publicado. */
  async function soleOwnerWedding() {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({ where: { id: weddingId }, data: { status: 'published' } });
    return { ana, weddingId };
  }

  /** Ana e Marcos, os dois donos de um casamento publicado. */
  async function twoOwners() {
    const ana = await signedInUser({ app });
    const marcos = await signedInUser({ app, name: 'Marcos Lima' });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.membership.create({ data: { weddingId, userId: marcos.userId, role: 'owner' } });
    await db.partner.updateMany({ where: { weddingId, slot: 2 }, data: { userId: marcos.userId } });
    await db.wedding.update({ where: { id: weddingId }, data: { status: 'published' } });
    return { ana, marcos, weddingId };
  }

  it('RN08 - a desistência pedida no meio da prévia: as travas são de um instante só', async () => {
    const { ana, weddingId } = await soleOwnerWedding();
    const paymentId = await seedPaidPayment({ weddingId, ownerId: ana.userId });
    const read = async () => (await preview(ana.cookie).expect(200)).body as unknown;

    const before = await read();
    expect(before).toMatchObject({ refundOffers: [{ paymentId }] });
    const during = await writeBetweenReads({
      before: /"payments"/,
      write: () =>
        db.payment.update({
          where: { id: paymentId },
          data: {
            status: 'refund_requested',
            refundOrigin: 'couple',
            refundRequestedAt: new Date(),
          },
        }),
      read,
    });
    expect(during).toEqual(before);
    expect(await read()).toMatchObject({ refundOffers: [] });
  });

  describe('o pedido', () => {
    it('RN08 - o e-mail digitado tem de ser o da conta, e a sessão tem de ser recente', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const wrong = await ask(ana.cookie, 'outra.pessoa@kore.local').expect(400);
      expect(wrong.body.error).toBe('EMAIL_CONFIRMATION_MISMATCH');
      expect((await wedding(weddingId)).deletionScheduledFor).toBeNull();

      await old(ana.userId);
      expect((await ask(ana.cookie, ana.email).expect(403)).body.error).toBe('REAUTH_REQUIRED');
      expect(await db.accountDeletionRequest.count({ where: { userId: ana.userId } })).toBe(0);
    });

    it('RN08, RN09 - pedir marca o casamento do único dono, tira o site do ar e devolve o fim do acesso', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      expect(await siteState(weddingId)).toBe('live');

      // O e-mail digitado vale em maiúsculas e com espaços.
      const response = await ask(ana.cookie, `  ${ana.email.toUpperCase()} `).expect(200);
      const accessEndsAt = new Date(response.body.accessEndsAt as string);
      // 00:00 de Brasília (03:00 UTC), 7 dias depois de hoje em Brasília.
      expect(accessEndsAt.getUTCHours()).toBe(3);
      expect(accessEndsAt.getUTCMinutes()).toBe(0);
      expect(accessEndsAt.getTime() - Date.now()).toBeGreaterThan(6 * DAY);
      expect(accessEndsAt.getTime() - Date.now()).toBeLessThanOrEqual(8 * DAY);

      const marked = await wedding(weddingId);
      expect(dayOf(marked.deletionScheduledFor)).toBe(dayOf(accessEndsAt));
      expect(marked.accountDeletionRequestId).not.toBeNull();
      expect(marked.deletionRequestedByUserId).toBe(ana.userId);
      expect(marked.status).toBe('published');
      expect(await siteState(weddingId)).toBe('expired');

      const body = (await me(ana.cookie).expect(200)).body;
      expect(body.user.deletion).toEqual({
        requestedAt: expect.any(String),
        accessEndsAt: accessEndsAt.toISOString(),
        soleOwnerAfterCancel: [],
      });
      const membership = (
        body.memberships as { weddingId: string; lifecycle: { deletionSource: string } }[]
      ).find((item) => item.weddingId === weddingId);
      expect(membership?.lifecycle.deletionSource).toBe('account');

      const log = await db.applicationLog.findFirstOrThrow({
        where: { action: 'user.deletion_requested', actorUserId: ana.userId },
      });
      expect(log.data).toEqual({ origin: 'self', accessEndsAt: accessEndsAt.toISOString() });
      const [mail] = await waitForInbox({ to: ana.email, subject: SUBJECT.requested });
      expect(await messageText({ id: mail.ID })).toContain(
        `O casamento de Ana e Marcos, em ${phrase(dayOf(marked.deletionScheduledFor)!)}`,
      );
    });

    it('RN19 - o e-mail diz a trava de cada tipo, com a data de Brasília, e só as desta conta', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const other = await soleOwnerWedding();
      await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
      await seedPaidPayment({ weddingId, ownerId: ana.userId });
      const shown = (await preview(ana.cookie).expect(200)).body.holds as {
        kind: string;
        until: string | null;
      }[];
      expect(shown.map((hold) => hold.kind).sort()).toEqual(['refund_window', 'wedding_blocked']);
      const until = shown.find((hold) => hold.kind === 'refund_window')!.until!;
      await ask(ana.cookie, ana.email).expect(200);
      const [mail] = await waitForInbox({ to: ana.email, subject: SUBJECT.requested });
      const text = await messageText({ id: mail.ID });
      expect(text).toContain('Parte da exclusão espera o fim do bloqueio, até terminar.');
      // 23:59 de Brasília do último dia já é o dia seguinte em UTC.
      const lastDay = localDate({ at: new Date(until), timezone: DEFAULT_TIMEZONE });
      expect(text).toContain(
        `Parte da exclusão espera o prazo de desistência, até ${phrase(lastDay)}`,
      );

      await ask(other.ana.cookie, other.ana.email).expect(200);
      const [plain] = await waitForInbox({ to: other.ana.email, subject: SUBJECT.requested });
      expect(await messageText({ id: plain.ID })).not.toContain('Parte da exclusão espera');
    });

    it('RN09 - o casamento do pedido não aceita mais escrita, mas o Desistir do CDC passa', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await ask(ana.cookie, ana.email).expect(200);

      const frozen = await send('patch', `/v1/weddings/${weddingId}/site`, ana.cookie, {});
      expect(frozen.status).toBe(409);
      expect(frozen.body.error).toBe('WEDDING_DELETION_SCHEDULED');
      // Desistir (475, A8): passa pelo guard (aqui, sem o pagamento, o caso de uso responde).
      const refund = await send(
        'post',
        `/v1/weddings/${weddingId}/payments/${randomUUID()}/refund-request`,
        ana.cookie,
        {},
      );
      expect(refund.status).not.toBe(409);
      expect(refund.body.error).not.toBe('WEDDING_DELETION_SCHEDULED');
      expect(refund.body.error).not.toBe('ACCOUNT_DELETION_SCHEDULED');
    });

    it('RN09 - um segundo pedido recebe 409 com o mesmo fim do acesso, e os pedidos não somam', async () => {
      const { ana } = await soleOwnerWedding();
      const first = await ask(ana.cookie, ana.email).expect(200);
      const second = await ask(ana.cookie, ana.email).expect(409);
      expect(second.body).toMatchObject({
        error: 'ACCOUNT_DELETION_SCHEDULED',
        accessEndsAt: first.body.accessEndsAt,
      });
      expect(await db.accountDeletionRequest.count({ where: { userId: ana.userId } })).toBe(1);
    });

    it('RN17 - Admin e suporte ficam fora: 403 ACCOUNT_DELETION_NOT_ALLOWED, e a prévia também', async () => {
      const admin = await staffUser({ app, role: 'admin' });
      const support = await staffUser({ app, role: 'support' });
      for (const staff of [admin, support]) {
        expect((await ask(staff.cookie, staff.email).expect(403)).body.error).toBe(
          'ACCOUNT_DELETION_NOT_ALLOWED',
        );
        expect((await preview(staff.cookie).expect(403)).body.error).toBe(
          'ACCOUNT_DELETION_NOT_ALLOWED',
        );
      }
      expect(await db.accountDeletionRequest.count({ where: { userId: admin.userId } })).toBe(0);
    });

    it('RN08 (484(3)) - com o Cancelar de uma troca de e-mail valendo, 409 RECENT_ACCESS_CHANGE com a data', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const until = new Date(Date.now() + 3 * DAY);
      await owner.query(
        `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
           changed_at, cancel_expires_at) VALUES ($1, $2, $3, $4, $5, now(), $6)`,
        [
          randomUUID(),
          ana.userId,
          `antigo.${randomUUID()}@kore.local`,
          ana.email,
          randomUUID(),
          until,
        ],
      );
      const refused = await ask(ana.cookie, ana.email).expect(409);
      expect(refused.body).toMatchObject({
        error: 'RECENT_ACCESS_CHANGE',
        availableAt: until.toISOString(),
      });
      expect((await wedding(weddingId)).deletionScheduledFor).toBeNull();
      // Vencido o Cancelar, o pedido passa.
      await owner.query(
        `UPDATE email_changes SET cancel_expires_at = now() - interval '1 second'
         WHERE user_id = $1`,
        [ana.userId],
      );
      await ask(ana.cookie, ana.email).expect(200);
    });

    it('RN13 - o casamento que o casal já pôs em exclusão não é remarcado pela conta', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const date = new Date(Date.now() + 3 * DAY);
      date.setUTCHours(0, 0, 0, 0);
      await db.wedding.update({
        where: { id: weddingId },
        data: { deletionScheduledFor: date, deletionRequestedByUserId: ana.userId },
      });
      await ask(ana.cookie, ana.email).expect(200);
      expect(await wedding(weddingId)).toMatchObject({
        deletionScheduledFor: date,
        accountDeletionRequestId: null,
      });
      const body = (await me(ana.cookie).expect(200)).body;
      expect(
        (body.memberships as { lifecycle: { deletionSource: string } }[])[0].lifecycle
          .deletionSource,
      ).toBe('wedding');
      // Cancelar a conta não mexe no que é do casal.
      await cancel(ana.cookie).expect(204);
      expect((await wedding(weddingId)).deletionScheduledFor).toEqual(date);
    });

    it('RN14 - os casamentos sem dono que a cerimonialista criou saem junto, e só os dela', async () => {
      const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const other = await seedReferrer({ db, kind: 'planner', name: 'Outra Assessora' });
      const cookie = await openSession({ app, userId: planner.userId });
      const mine = await seedReferrerWedding({ db, referrerUserId: planner.userId });
      const notMine = await seedReferrerWedding({ db, referrerUserId: other.userId });
      const email = (await db.user.findUniqueOrThrow({ where: { id: planner.userId } })).email;

      const body = (await preview(cookie).expect(200)).body;
      expect(body.weddings).toEqual([
        expect.objectContaining({
          weddingId: mine.weddingId,
          name: 'Fernanda & João',
          ownerless: true,
          outcome: 'deleted',
        }),
      ]);
      await ask(cookie, email!).expect(200);
      expect((await wedding(mine.weddingId)).accountDeletionRequestId).not.toBeNull();
      expect((await wedding(notMine.weddingId)).deletionScheduledFor).toBeNull();
      expect(await siteState(mine.weddingId)).not.toBe('live');

      // O "Meus casamentos" da cerimonialista que ainda colabora mostra a origem.
      const list = (await http().get('/v1/me/weddings').set('Cookie', cookie).expect(200)).body;
      expect(
        (list.weddings as { weddingId: string; deletionSource: string | null }[]).find(
          (item) => item.weddingId === mine.weddingId,
        )?.deletionSource,
      ).toBe('account');
    });
  });

  describe('o Pix pendente', () => {
    /** Um casamento pago há 10 dias, com um Pix de extensão ainda por pagar. */
    async function pendingPix({ cookie, weddingId }: { cookie: string; weddingId: string }) {
      const today = localDate({ at: new Date(), timezone: DEFAULT_TIMEZONE });
      const eventDate = addMonths({ day: today, months: 2 });
      const endDate = addMonths({ day: eventDate, months: 3 });
      await db.wedding.update({
        where: { id: weddingId },
        data: { status: 'draft', eventDate: new Date(`${eventDate}T00:00:00Z`) },
      });
      const { paymentId } = await publishByPayment({ app, cookie, weddingId, endDate });
      await db.payment.update({
        where: { id: paymentId },
        data: { paidAt: new Date(`${addDays({ day: today, days: -10 })}T12:00:00Z`) },
      });
      const pix = expectStatus(
        await payForExtension({
          app,
          cookie,
          weddingId,
          endDate: addMonths({ day: endDate, months: 2 }),
          method: 'pix',
        }),
        201,
      );
      return pix.body.paymentId as string;
    }
    const statusOf = async (id: string) =>
      (await db.payment.findUniqueOrThrow({ where: { id } })).status;
    const chargeOf = (id: string) =>
      app.get(LocalGatewayStore).chargeByReference({ externalReference: id });

    it('RN08 (496(6)) - o pedido cancela o Pix pendente do casamento que sai, e só o dele', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const pixId = await pendingPix({ cookie: ana.cookie, weddingId });
      // Ana também é dona, com Marcos, de um casamento que continua: o Pix dele fica.
      const shared = await twoOwners();
      const sharedPixId = await pendingPix({
        cookie: shared.ana.cookie,
        weddingId: shared.weddingId,
      });
      await db.membership.updateMany({
        where: { weddingId: shared.weddingId, userId: shared.ana.userId },
        data: { userId: ana.userId },
      });
      expect(await statusOf(pixId)).toBe('pending');

      await ask(ana.cookie, ana.email).expect(200);
      const deadline = Date.now() + 10_000;
      while ((await statusOf(pixId)) === 'pending' && Date.now() < deadline)
        await new Promise((done) => setTimeout(done, 100));
      expect(await statusOf(pixId)).toBe('canceled');
      expect(await chargeOf(pixId)).toMatchObject({ status: 'canceled' });

      expect(await statusOf(sharedPixId)).toBe('pending');
      expect(await chargeOf(sharedPixId)).toMatchObject({ status: 'pending' });
    });
  });

  describe('a prévia', () => {
    it('RN08 - o único dono vê o casamento e a data; quem tem outro dono vê que o casamento fica', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      const solo = await soleOwnerWedding();

      const kept = (await preview(ana.cookie).expect(200)).body;
      expect(kept.weddings).toEqual([
        {
          weddingId,
          name: 'Ana & Marcos',
          eventDate: null,
          outcome: 'kept',
          ownerless: false,
          deletionDate: null,
          otherOwnerRequested: false,
        },
      ]);
      expect(kept.holds).toEqual([]);
      expect(kept.refundOffers).toEqual([]);
      expect(kept.payout).toBeNull();

      const sole = (await preview(solo.ana.cookie).expect(200)).body;
      expect(sole.accountDeletionDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(sole.weddings).toEqual([
        expect.objectContaining({
          weddingId: solo.weddingId,
          outcome: 'deleted',
          deletionDate: sole.accountDeletionDate,
        }),
      ]);

      // Ana pede; para Marcos, o casamento passa a sair junto se ele pedir também.
      await ask(ana.cookie, ana.email).expect(200);
      const second = (await preview(marcos.cookie).expect(200)).body;
      expect(second.weddings).toEqual([
        expect.objectContaining({ weddingId, outcome: 'deleted', otherOwnerRequested: true }),
      ]);
    });

    it('501(7) - a cerimonialista vê os casamentos em que colabora como os que continuam com o casal', async () => {
      const { ana, weddingId } = await twoOwners();
      const juliana = await signedInUser({ app, name: 'Juliana Prado' });
      const join = (id: string, removedAt: Date | null = null) =>
        db.membership.create({
          data: { weddingId: id, userId: juliana.userId, role: 'collaborator', removedAt },
        });
      await join(weddingId);
      // O bloqueio e o pedido de um dos donos são do casal: não travam nem aparecem para ela.
      await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
      await ask(ana.cookie, ana.email).expect(200);
      // Fora da lista: o de que já saiu e o que o casal pôs em exclusão, que não continua.
      await join((await soleOwnerWedding()).weddingId, new Date());
      const leaving = await soleOwnerWedding();
      await join(leaving.weddingId);
      await ask(leaving.ana.cookie, leaving.ana.email).expect(200);

      const { weddings, holds } = (await preview(juliana.cookie).expect(200)).body as {
        weddings: unknown[];
        holds: unknown[];
      };

      expect(weddings).toEqual([
        {
          weddingId,
          name: 'Ana & Marcos',
          eventDate: null,
          outcome: 'kept',
          ownerless: false,
          deletionDate: null,
          otherOwnerRequested: false,
        },
      ]);
      expect(holds).toEqual([]);
    });

    it('RN08 - o bloqueio do casamento aparece como trava', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
      const body = (await preview(ana.cookie).expect(200)).body;
      expect(body.holds).toEqual([
        { kind: 'wedding_blocked', weddingName: 'Ana & Marcos', until: null },
      ]);
    });

    it.each([
      ['refund_requested', 'refund_in_progress'],
      ['disputed', 'dispute'],
    ] as const)('RN08 - o pagamento %s aparece como trava %s, sem data', async (status, kind) => {
      const { ana, weddingId } = await soleOwnerWedding();
      await seedPaidPayment({ weddingId, ownerId: ana.userId, status });
      const { holds } = (await preview(ana.cookie).expect(200)).body as { holds: unknown };
      expect(holds).toEqual([{ kind, weddingName: 'Ana & Marcos', until: null }]);
    });

    describe('o saldo do repasse de encerramento', () => {
      const FIRST = new Date('2099-03-10T15:00:00.000Z');
      const LAST = new Date('2099-05-20T15:00:00.000Z');
      type Commission = {
        status: 'pending' | 'available' | 'held' | 'blocked' | 'reversed' | 'paid';
        amountCents: number;
        availableAt?: Date;
      };

      /** Juliana, cerimonialista, com as comissões e os ajustes dados; devolve o bloco da prévia. */
      async function payoutOf({
        commissions = [],
        adjustments = [],
        taxId = false,
        pixKey = false,
      }: {
        commissions?: Commission[];
        adjustments?: number[];
        taxId?: boolean;
        pixKey?: boolean;
      }) {
        const { userId } = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
        const { id: referrerId } = await db.referrer.findUniqueOrThrow({ where: { userId } });
        if (taxId)
          await db.referrer.update({
            where: { id: referrerId },
            data: {
              taxIdType: 'cpf',
              taxIdEncrypted: 'cifrado',
              taxIdHash: randomUUID(),
              taxIdHashVersion: 1,
            },
          });
        if (pixKey)
          await db.referrerPixKey.create({
            data: {
              referrerId,
              keyType: 'email',
              keyEncrypted: 'cifrado',
              keyHash: randomUUID(),
              keyMasked: 'jul***@prado.com.br',
              status: 'active',
            },
          });
        for (const commission of commissions) {
          const couple = await soleOwnerWedding();
          const paymentId = await seedPaidPayment({
            weddingId: couple.weddingId,
            ownerId: couple.ana.userId,
          });
          await db.commission.create({
            data: {
              referrerId,
              weddingId: couple.weddingId,
              paymentId,
              baseAmountCents: commission.amountCents * 5,
              ratePercent: 20,
              amountCents: commission.amountCents,
              status: commission.status,
              availableAt: commission.availableAt ?? new Date(Date.now() - DAY),
              receivedAt: new Date(Date.now() - 31 * DAY),
              ...(commission.status === 'blocked'
                ? { blockReason: 'wedding_blocked' as const }
                : {}),
              ...(commission.status === 'reversed' ? { reversedAt: new Date() } : {}),
              ...(commission.status === 'paid' ? { paidAt: new Date() } : {}),
            },
          });
        }
        for (const amountCents of adjustments)
          await db.commissionAdjustment.create({
            data: { referrerId, amountCents, reason: 'manual', note: 'acerto' },
          });
        const cookie = await openSession({ app, userId });
        const { body } = await preview(cookie).expect(200);
        return (body as { payout: Record<string, unknown> | null }).payout;
      }

      it('RN08 e RN15 (496(1)) - com duas comissões a liberar, a data é a da última', async () => {
        expect(
          await payoutOf({
            commissions: [
              { status: 'pending', amountCents: 2000, availableAt: LAST },
              { status: 'pending', amountCents: 1500, availableAt: FIRST },
              { status: 'available', amountCents: 3100 },
            ],
            taxId: true,
            pixKey: true,
          }),
        ).toEqual({
          balanceCents: 6600,
          pendingCents: 3500,
          expectedDate: LAST.toISOString(),
          noDateReason: null,
          installmentsCents: 0,
          twoPayouts: false,
          firstPayoutWaits: false,
          hasTaxId: true,
          hasPixKey: true,
        });
      });

      it.each(['held', 'blocked'] as const)(
        'RN08 e RN15 (496(1)) - comissão %s não tem data para liberar: a previsão fica nula e o valor não entra',
        async (status) => {
          expect(
            await payoutOf({
              commissions: [
                { status: 'pending', amountCents: 2000, availableAt: FIRST },
                { status, amountCents: 900, availableAt: LAST },
              ],
            }),
          ).toEqual({
            balanceCents: 2000,
            pendingCents: 2000,
            expectedDate: null,
            noDateReason: status,
            installmentsCents: 0,
            twoPayouts: false,
            firstPayoutWaits: false,
            hasTaxId: false,
            hasPixKey: false,
          });
        },
      );

      it('RN08 - a comissão que já caiu ou já foi paga não muda a data nem o saldo', async () => {
        expect(
          await payoutOf({
            commissions: [
              { status: 'pending', amountCents: 2000, availableAt: FIRST },
              { status: 'reversed', amountCents: 900, availableAt: LAST },
              { status: 'paid', amountCents: 700, availableAt: LAST },
            ],
          }),
        ).toMatchObject({
          balanceCents: 2000,
          pendingCents: 2000,
          expectedDate: FIRST.toISOString(),
        });
      });

      it('RN08 - só com saldo disponível, nada a liberar e nenhuma data', async () => {
        expect(
          await payoutOf({ commissions: [{ status: 'available', amountCents: 3100 }] }),
        ).toMatchObject({ balanceCents: 3100, pendingCents: 0, expectedDate: null });
      });

      it('RN08 - o documento e a chave são os da própria pessoa, não os de outra indicadora', async () => {
        const commissions: Commission[] = [{ status: 'available', amountCents: 3100 }];
        expect(await payoutOf({ commissions, taxId: true, pixKey: true })).toMatchObject({
          hasTaxId: true,
          hasPixKey: true,
        });
        expect(await payoutOf({ commissions })).toMatchObject({
          hasTaxId: false,
          hasPixKey: false,
        });
      });

      it('RN08 - sem saldo nem comissão, o bloco é nulo', async () => {
        expect(await payoutOf({})).toBeNull();
      });

      it('RN08 - o ajuste ainda não abatido entra no saldo, e o que o zera tira o bloco', async () => {
        const commissions: Commission[] = [{ status: 'available', amountCents: 3100 }];
        expect(await payoutOf({ commissions, adjustments: [-600] })).toMatchObject({
          balanceCents: 2500,
          pendingCents: 0,
          expectedDate: null,
        });
        expect(await payoutOf({ commissions, adjustments: [-3100] })).toBeNull();
      });
    });
  });

  describe('o cancelar', () => {
    it('RN09 - só o botão cancela: desfaz a marca, volta o site, não manda e-mail e exige login recente', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await ask(ana.cookie, ana.email).expect(200);
      await waitForInbox({ to: ana.email, subject: SUBJECT.requested });
      const before = (await inbox({ to: ana.email })).length;

      // Entrar de novo não cancela: outra sessão segue com o pedido.
      const again = await openSession({ app, userId: ana.userId });
      expect((await me(again).expect(200)).body.user.deletion).not.toBeNull();

      await old(ana.userId);
      expect((await cancel(ana.cookie).expect(403)).body.error).toBe('REAUTH_REQUIRED');
      expect(await siteState(weddingId)).toBe('expired');

      await recent(ana.userId);
      await cancel(ana.cookie).expect(204);
      expect(await wedding(weddingId)).toMatchObject({
        deletionScheduledFor: null,
        deletionRequestedByUserId: null,
        accountDeletionRequestId: null,
      });
      expect(await siteState(weddingId)).toBe('live');
      expect((await me(ana.cookie).expect(200)).body.user.deletion).toBeNull();
      expect(
        await db.accountDeletionRequest.findFirstOrThrow({ where: { userId: ana.userId } }),
      ).toMatchObject({ status: 'canceled', canceledAt: expect.any(Date) });
      expect(
        await db.applicationLog.count({
          where: { action: 'user.deletion_canceled', actorUserId: ana.userId },
        }),
      ).toBe(1);
      // 484(12): cancelar não manda e-mail.
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect((await inbox({ to: ana.email })).length).toBe(before);

      // S6: já cancelado (noutro aparelho), 409; e dá para pedir de novo.
      expect((await cancel(ana.cookie).expect(409)).body.error).toBe('NO_ACCOUNT_DELETION');
      await ask(ana.cookie, ana.email).expect(200);
    });

    it('RN09 - o Cancelar devolve o site e a equipe do evento', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const slug = (await wedding(weddingId)).slug as string;
      const staff = await signedInUser({ app, name: 'Carla Souza' });
      const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
      await db.wedding.update({ where: { id: weddingId }, data: { eventDate: today } });
      await db.eventStaffAccess.create({
        data: {
          weddingId,
          userId: staff.userId,
          email: `${randomUUID()}@kore.local`,
          grantedByUserId: ana.userId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + 30 * DAY),
          status: 'accepted',
          acceptedAt: new Date(Date.now() - 20 * DAY),
        },
      });
      const site = () => http().get(`/v1/sites/${slug}`);
      const state = async () =>
        (
          (await me(staff.cookie).expect(200)).body.eventStaffAccesses as {
            weddingId: string;
            state: string;
          }[]
        ).find((item) => item.weddingId === weddingId)?.state;
      await site().expect(200);
      expect(await state()).toBe('open');

      await ask(ana.cookie, ana.email).expect(200);
      expect((await site().expect(410)).body.error).toBe('SITE_EXPIRED');
      expect(await state()).toBe('suspended');

      await cancel(ana.cookie).expect(204);
      await site().expect(200);
      expect(await state()).toBe('open');
    });

    it('RN09 - o Cancelar do casamento responde 409 ACCOUNT_DELETION_SCHEDULED no marcado pela conta', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const response = await ask(ana.cookie, ana.email).expect(200);
      const canceled = await send('post', `/v1/weddings/${weddingId}/deletion/cancel`, ana.cookie);
      expect(canceled.status).toBe(409);
      expect(canceled.body).toMatchObject({
        error: 'ACCOUNT_DELETION_SCHEDULED',
        accessEndsAt: response.body.accessEndsAt,
      });
      expect((await wedding(weddingId)).deletionScheduledFor).not.toBeNull();
    });

    it('RN09 (D4) - o Cancelar da troca de e-mail desfaz também uma exclusão aberta', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const oldEmail = `antigo.${randomUUID()}@kore.local`;
      const token = randomUUID();
      const tokens = app.get<SessionTokens>(SESSION_TOKENS);
      // A defesa extra: uma troca com o Cancelar valendo e uma exclusão aberta, o
      // que o pedido já recusa (484(3)); aqui montada à mão, como o dono das tabelas.
      await owner.query(
        `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
           changed_at, cancel_expires_at) VALUES ($1, $2, $3, $4, $5, now(), now() + interval '3 days')`,
        [randomUUID(), ana.userId, oldEmail, ana.email, tokens.hash({ token })],
      );
      const requestId = randomUUID();
      await owner.query(
        `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on)
         VALUES ($1, $2, 'self', now(), current_date + 7)`,
        [requestId, ana.userId],
      );
      await owner.query(
        `UPDATE weddings SET deletion_scheduled_for = current_date + 7,
           deletion_requested_by_user_id = $3, account_deletion_request_id = $2 WHERE id = $1`,
        [weddingId, requestId, ana.userId],
      );

      const response = await http()
        .post('/v1/email-change-cancellations')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', ip())
        .send({ token })
        .expect(200);
      expect(response.body).toEqual({ deletionCanceled: true, pixKeyCanceled: false });
      expect((await wedding(weddingId)).accountDeletionRequestId).toBeNull();
      expect(
        (await db.accountDeletionRequest.findUniqueOrThrow({ where: { id: requestId } })).status,
      ).toBe('canceled');
      const alert = await db.alert.findFirstOrThrow({
        where: { type: 'email_change_canceled', entityId: ana.userId },
      });
      expect(alert.data).toMatchObject({ deletionCanceled: true });
    });
  });

  describe('o congelamento', () => {
    const body = (route: string) =>
      route.endsWith('/confirm') ? { token: 'x', code: '123456' } : { email: 'x@kore.local' };

    it('RN09 (484(8)) - a lista do OpenAPI é a das rotas congeladas, cada uma com 409 e o fim do acesso', async () => {
      const spec = JSON.parse(readFileSync('openapi.json', 'utf8')) as {
        paths: Record<string, Record<string, Record<string, unknown>>>;
      };
      const declared = Object.entries(spec.paths)
        .flatMap(([path, operations]) =>
          Object.entries(operations)
            .filter(([, operation]) => operation['x-frozen-during-account-deletion'] === true)
            .map(([method]) => `${method.toUpperCase()} ${path}`),
        )
        .sort();
      expect(declared).toEqual([...FROZEN].sort());

      const { ana, weddingId } = await soleOwnerWedding();
      const first = await ask(ana.cookie, ana.email).expect(200);
      for (const route of FROZEN) {
        const path = route
          .replace('POST ', '')
          .replace('{weddingId}', weddingId)
          .replace('{id}', randomUUID());
        const response = await send('post', path, ana.cookie, body(path));
        expect([route, response.status]).toEqual([route, 409]);
        expect(response.body).toMatchObject({
          error: 'ACCOUNT_DELETION_SCHEDULED',
          accessEndsAt: first.body.accessEndsAt,
        });
      }
      // Cancelada a exclusão, a rota volta a ser a de sempre (aqui, a validação).
      await cancel(ana.cookie).expect(204);
      const free = await send('post', '/v1/me/email-change', ana.cookie, { email: 'invalido' });
      expect(free.status).toBe(400);
    });

    it('RN09 - entrar continua liberado, mas o login não grava método novo', async () => {
      const { ana } = await soleOwnerWedding();
      const accounts = app.get<UserAccounts>(USER_ACCOUNTS);
      const identities = () => db.authIdentity.count({ where: { userId: ana.userId } });
      const before = await identities();
      await ask(ana.cookie, ana.email).expect(200);
      await accounts.ensureIdentity({
        userId: ana.userId,
        provider: 'google',
        providerSubject: randomUUID(),
      });
      expect(await identities()).toBe(before);
      await cancel(ana.cookie).expect(204);
      await accounts.ensureIdentity({
        userId: ana.userId,
        provider: 'google',
        providerSubject: randomUUID(),
      });
      expect(await identities()).toBe(before + 1);
    });
  });

  describe('o expurgo', () => {
    it('RN13 (A5) - o expurgo diário e o dos sem dono não tocam o casamento marcado', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await ask(ana.cookie, ana.email).expect(200);
      const later = new Date(Date.now() + 30 * DAY);
      await worker.get(PurgeRetainedWeddings).execute({ now: later, weddingId });
      expect((await wedding(weddingId)).status).toBe('published');

      // O sem dono da cerimonialista: parado há muito tempo, mas marcado.
      const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const orphan = await seedReferrerWedding({ db, referrerUserId: planner.userId });
      await db.membership.deleteMany({ where: { weddingId: orphan.weddingId } });
      const cookie = await openSession({ app, userId: planner.userId });
      const email = (await db.user.findUniqueOrThrow({ where: { id: planner.userId } })).email;
      await ask(cookie, email!).expect(200);
      await db.wedding.update({
        where: { id: orphan.weddingId },
        data: { lastActivityAt: new Date(Date.now() - 400 * DAY) },
      });
      await worker.get(PurgeOwnerlessWeddings).execute({ now: new Date(Date.now() + 400 * DAY) });
      await worker.get(PurgeOwnerlessWeddings).execute({ now: new Date(Date.now() + 800 * DAY) });
      expect((await wedding(orphan.weddingId)).status).not.toBe('purged');
    });
  });

  describe('dois donos', () => {
    it('RN09 (D9) - o segundo pedido conta como o do único dono, e o primeiro é avisado', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      await ask(ana.cookie, ana.email).expect(200);
      // Com Marcos ativo, o casamento fica fora da exclusão de Ana.
      expect((await wedding(weddingId)).accountDeletionRequestId).toBeNull();
      const [toMarcos] = await waitForInbox({
        to: marcos.email,
        subject: SUBJECT.otherOwner('Ana'),
      });
      expect(await messageText({ id: toMarcos.ID })).toContain(
        'O casamento, o site e a lista continuam com você. O nome de Ana continua no site',
      );
      const [own] = await waitForInbox({ to: ana.email, subject: SUBJECT.requested });
      expect(await messageText({ id: own.ID })).toContain(
        'O casamento de Ana e Marcos continua com a outra pessoa.',
      );

      await ask(marcos.cookie, marcos.email).expect(200);
      const marked = await wedding(weddingId);
      expect(marked.accountDeletionRequestId).not.toBeNull();
      expect(marked.deletionRequestedByUserId).toBe(marcos.userId);
      const [toAna] = await waitForInbox({ to: ana.email, subject: SUBJECT.secondRequest });
      expect(await messageText({ id: toAna.ID })).toContain(
        'Marcos também pediu para excluir a conta. Com isso, o casamento de vocês será excluído em',
      );
    });

    it('492(1) - o casal já tinha posto o casamento em exclusão: o outro dono não lê que ele continua', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      const date = new Date(Date.now() + 3 * DAY);
      date.setUTCHours(0, 0, 0, 0);
      await db.wedding.update({
        where: { id: weddingId },
        data: { deletionScheduledFor: date, deletionRequestedByUserId: marcos.userId },
      });
      await ask(ana.cookie, ana.email).expect(200);
      const [toMarcos] = await waitForInbox({
        to: marcos.email,
        subject: SUBJECT.otherOwner('Ana'),
      });
      const text = await messageText({ id: toMarcos.ID });
      expect(text).toContain('Ana pediu para excluir a conta no Kore. O acesso sai em');
      expect(text).not.toContain('continua');
      // No e-mail de Ana, o casamento sai na data dele, não na da conta.
      const [own] = await waitForInbox({ to: ana.email, subject: SUBJECT.requested });
      const ownText = await messageText({ id: own.ID });
      expect(ownText).toContain(`O casamento de Ana e Marcos, em ${phrase(dayOf(date)!)}`);
      expect(ownText).not.toContain('continua com a outra pessoa');
    });

    it('491 e 492(1) - com mais de um casamento, cada um no seu lugar, e um aviso só ao outro dono', async () => {
      const { ana, marcos, weddingId: kept } = await twoOwners();
      const { weddingId: sole } = await seedWedding({ db, ownerId: ana.userId });
      const { weddingId: leaving } = await seedWedding({ db, ownerId: ana.userId });
      await db.membership.create({
        data: { weddingId: leaving, userId: marcos.userId, role: 'owner' },
      });
      for (const [weddingId, displayName] of [
        [sole, 'Davi Rocha'],
        [leaving, 'Enzo Reis'],
      ])
        await db.partner.updateMany({ where: { weddingId, slot: 2 }, data: { displayName } });
      const date = new Date(Date.now() + 3 * DAY);
      date.setUTCHours(0, 0, 0, 0);
      await db.wedding.update({
        where: { id: leaving },
        data: { deletionScheduledFor: date, deletionRequestedByUserId: ana.userId },
      });

      // Contado na chamada, e não na caixa: um segundo e-mail atrasado não escapa.
      const otherOwner = jest.spyOn(
        app.get<AccountDeletionMailer>(ACCOUNT_DELETION_MAILER),
        'otherOwner',
      );
      try {
        await ask(ana.cookie, ana.email).expect(200);
        expect(otherOwner.mock.calls.map(([{ notice }]) => [notice.to, notice.outcome])).toEqual([
          [marcos.email, 'kept'],
        ]);
      } finally {
        otherOwner.mockRestore();
      }
      const [own] = await waitForInbox({ to: ana.email, subject: SUBJECT.requested });
      const text = await messageText({ id: own.ID });
      const accountDay = dayOf((await wedding(sole)).deletionScheduledFor)!;
      expect(text).toContain(`O casamento de Ana e Davi, em ${phrase(accountDay)}`);
      expect(text).toContain(`O casamento de Ana e Enzo, em ${phrase(dayOf(date)!)}`);
      expect(text).toContain('O casamento de Ana e Marcos continua com a outra pessoa.');
      expect((await wedding(kept)).deletionScheduledFor).toBeNull();

      const subject = SUBJECT.otherOwner('Ana');
      const [toMarcos] = await waitForInbox({ to: marcos.email, subject });
      expect(await messageText({ id: toMarcos.ID })).toContain('continuam com você');
    });

    it('495 - quem pediu primeiro e está com a conta bloqueada desiste por escrito, até o fim do próprio acesso', async () => {
      const { ana, marcos } = await twoOwners();
      await ask(ana.cookie, ana.email).expect(200);
      // O acesso de Ana termina antes do de Marcos.
      const anaEnds = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
      await owner.query(
        `UPDATE account_deletion_requests SET access_ends_on = $2::date WHERE user_id = $1`,
        [ana.userId, anaEnds],
      );
      await db.user.update({ where: { id: ana.userId }, data: { status: 'blocked' } });
      await ask(marcos.cookie, marcos.email).expect(200);
      const [mail] = await waitForInbox({ to: ana.email, subject: SUBJECT.secondRequest });
      const text = await messageText({ id: mail.ID });
      expect(text).toContain(
        `Para desistir da sua exclusão e manter o casamento, escreva para privacidade@kore.com.br até ${phrase(anaEnds)}`,
      );
      expect(text).not.toContain('Se você cancelar');
      expect(text).not.toContain('Abrir o Kore');
    });

    it('RN09 - os dois pedidos ao mesmo tempo: o casamento é marcado uma vez só', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      const [a, b] = await Promise.all([
        ask(ana.cookie, ana.email),
        ask(marcos.cookie, marcos.email),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const marked = await wedding(weddingId);
      expect(marked.accountDeletionRequestId).not.toBeNull();
      const requests = await db.accountDeletionRequest.findMany({
        where: { userId: { in: [ana.userId, marcos.userId] } },
      });
      // Quem leva o casamento depende de quem chegou primeiro à trava: um dos dois.
      expect(requests.map((request) => request.id)).toContain(marked.accountDeletionRequestId);
    });

    it('RN09 - se a pessoa que pediu primeiro cancela, o casamento do outro pedido volta', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      await ask(ana.cookie, ana.email).expect(200);
      await ask(marcos.cookie, marcos.email).expect(200);
      expect((await wedding(weddingId)).deletionScheduledFor).not.toBeNull();
      await cancel(ana.cookie).expect(204);
      expect(await wedding(weddingId)).toMatchObject({
        deletionScheduledFor: null,
        accountDeletionRequestId: null,
      });
      expect((await me(marcos.cookie).expect(200)).body.user.deletion).not.toBeNull();
    });

    it('S3 - Marcos é avisado de que o Cancelar o deixa sozinho enquanto Ana tem o pedido aberto', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      await ask(ana.cookie, ana.email).expect(200);
      await ask(marcos.cookie, marcos.email).expect(200);
      const body = (await me(marcos.cookie).expect(200)).body;
      expect(body.user.deletion.soleOwnerAfterCancel).toEqual([
        { weddingId, name: 'Ana & Marcos' },
      ]);
      // O pedido de quem pediu primeiro não tem casamento marcado: nada a avisar.
      expect((await me(ana.cookie).expect(200)).body.user.deletion.soleOwnerAfterCancel).toEqual(
        [],
      );

      // Ana cancela: a lista de Marcos esvazia e o casamento volta.
      await cancel(ana.cookie).expect(204);
      expect((await me(marcos.cookie).expect(200)).body.user.deletion.soleOwnerAfterCancel).toEqual(
        [],
      );
    });
  });
});
