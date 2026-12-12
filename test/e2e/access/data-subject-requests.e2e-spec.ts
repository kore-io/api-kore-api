import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import {
  SESSION_TOKENS,
  type SessionTokens,
} from '@/modules/access/application/ports/session-token.port';
import {
  PlatformRoleDeletionScheduledError,
  changePlatformRole,
} from '@/cli/platform-role/change-platform-role';
import { ExecuteAccountDeletions } from '@/modules/billing/application/account-deletion/execute-account-deletions.use-case';
import {
  ACCOUNT_DELETION_EXECUTION_STORE,
  type AccountDeletionExecutionStore,
} from '@/modules/billing/application/ports/account-deletion-execution.store.port';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { AccountDeletionRequestedEmailHandler } from '@/modules/billing/infrastructure/jobs/account-deletion-requested-email.handler';
import { ACCOUNT_DELETION_REQUESTED_EMAIL_TAG } from '@/modules/billing/infrastructure/mail/outbox-account-deletion-mailer';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { TAX_ID_HASHER, type TaxIdHasher } from '@/shared/crypto/application/tax-id-hasher.port';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { waitUntilBlockedBy } from '../support/harness/lock-wait';
import { messageText, waitForInbox } from '../support/harness/mailpit';
import { randomCpf } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';
import { signedInUser, staffUser } from '../support/harness/sessions';

const ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60_000;
const ip = () => `198.54.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const REQUESTED_SUBJECT = 'Recebemos o pedido para excluir sua conta';
const MEMBER_NAMES = ['Bia', 'Carla', 'Duda'];
const REASON = 'Pedido por privacidade@kore.com.br, vindo de ana.antiga@gmail.com.';

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * A fila do titular e a exclusão pedida pelo Admin (Conta RN17 a RN19; decisões 471(7) e (8),
 * 484(5) e 484(15)): o mesmo caso de uso do app, com motivo, conferências no servidor, Alert, aviso
 * ao e-mail da conta, prazo de resposta de 15 dias e a assessoria da dona que saiu.
 */
describe('Conta: fila do titular e exclusão pelo Admin (Conta RN17 a RN19; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  /** O dono das tabelas: só para montar o que o app não grava e simular a passagem do tempo. */
  let owner: Client;
  let admin: { userId: string; email: string; cookie: string };
  let support: { userId: string; email: string; cookie: string };

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
    owner = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await owner.connect();
    admin = await staffUser({ app, role: 'admin' });
    support = await staffUser({ app, role: 'support' });
  });

  afterAll(async () => {
    await owner?.end();
    await worker?.close();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const send = (method: 'get' | 'post' | 'put', url: string, cookie: string, body?: object) => {
    const call = http()
      [method](url)
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip())
      .set('Cookie', cookie);
    return method === 'get' ? call : call.send(body);
  };
  const deleteAs = (cookie: string, userId: string, body: object) =>
    send('post', `/v1/admin/users/${userId}/deletion`, cookie, body);
  const queue = (cookie: string, query = '') =>
    send('get', `/v1/admin/data-subject-requests${query}`, cookie);
  const job = (now = new Date()) => worker.get(ExecuteAccountDeletions).execute({ now });
  /** O alerta como a tela do Admin o recebe; a lista é paginada, a do mais novo primeiro. */
  const shownAlert = async (alertId: string) => {
    for (let page = 1; ; page++) {
      const { body } = await send('get', `/v1/admin/alerts?page=${page}`, admin.cookie).expect(200);
      const items = body.items as ({ id: string } & Record<string, unknown>)[];
      const found = items.find((item) => item.id === alertId);
      if (found || items.length === 0) return found;
    }
  };
  /** Só o Alert do prazo, no dia dado: o job inteiro mexeria nos pedidos de outros testes. */
  const deadlines = (now: Date) =>
    worker
      .get(BackofficeTransaction)
      .run(() =>
        worker
          .get<AccountDeletionExecutionStore>(ACCOUNT_DELETION_EXECUTION_STORE)
          .openDeadlineAlerts({ now }),
      );
  const today = () => localDate({ at: new Date(), timezone: DEFAULT_TIMEZONE });
  const plusDays = (days: number, from = new Date()) =>
    localDate({ at: new Date(from.getTime() + days * DAY), timezone: DEFAULT_TIMEZONE });
  const requestOf = (userId: string) =>
    db.accountDeletionRequest.findFirstOrThrow({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  const alertsOf = (type: string, entityId: string) =>
    db.alert.findMany({ where: { type: type as never, entityId } });
  const CHECKS = { eventDateAndCity: true, partnerName: true };

  /** Passam os 7 dias: o fim do acesso e a data dos casamentos marcados vão para hoje. */
  async function due(userId: string) {
    await owner.query(
      `UPDATE account_deletion_requests SET access_ends_on = $2::date
       WHERE user_id = $1 AND status = 'scheduled'`,
      [userId, today()],
    );
    await owner.query(
      `UPDATE weddings SET deletion_scheduled_for = $2::date
       WHERE account_deletion_request_id IN
         (SELECT id FROM account_deletion_requests WHERE user_id = $1)`,
      [userId, today()],
    );
  }

  /** Ana, dona de um casamento publicado, com um pagamento de 4 últimos dígitos 4725. */
  async function ownerWithPayment({ status = 'paid' }: { status?: 'paid' | 'disputed' } = {}) {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({ where: { id: weddingId }, data: { status: 'published' } });
    const id = randomUUID();
    const paidAt = new Date(Date.now() - 30 * DAY);
    await db.payment.create({
      data: {
        id,
        weddingId,
        kind: 'extension',
        status,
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
        createdByUserId: ana.userId,
        paidAt,
        appliedAt: paidAt,
        cardLast4: '4242',
      },
    });
    return { ana, weddingId };
  }

  /** A pessoa indicadora com o CPF cadastrado. */
  async function referrerWithTaxId() {
    const taxId = randomCpf();
    const seeded = await seedReferrer({ db, kind: 'planner', name: 'Vera Indicadora' });
    const digest = app.get<TaxIdHasher>(TAX_ID_HASHER).digest({ taxId });
    await db.referrer.update({
      where: { userId: seeded.userId },
      data: {
        taxIdType: 'cpf',
        taxIdEncrypted: await app.get<FieldCipher>(FIELD_CIPHER).encrypt({
          plaintext: taxId,
          context: { table: 'referrers', column: 'tax_id_encrypted' },
        }),
        taxIdHash: digest.hash,
        taxIdHashVersion: digest.version,
      },
    });
    return { userId: seeded.userId, taxId };
  }

  describe('RN18 - o Admin abre o pedido pelo mesmo caso de uso', () => {
    it('RN19 - a fila, o pedido e a assessoria são só do Admin: o suporte e quem não é da equipe recebem 403', async () => {
      const ana = await signedInUser({ app });
      const outsider = await signedInUser({ app });
      for (const person of [support, outsider]) {
        await queue(person.cookie).expect(403);
        await deleteAs(person.cookie, ana.userId, { reason: REASON }).expect(403);
        await send('get', `/v1/admin/organizations/${randomUUID()}`, person.cookie).expect(403);
        await send('put', `/v1/admin/organizations/${randomUUID()}/owner`, person.cookie, {
          userId: randomUUID(),
          reason: REASON,
        }).expect(403);
      }
      expect(await db.accountDeletionRequest.count({ where: { userId: ana.userId } })).toBe(0);
    });

    it('RN18 - o usuário bloqueado que escreveu pelo canal de privacidade entra no mesmo fluxo: 7 dias, e-mail à conta, Alert e log do Admin', async () => {
      const { ana, weddingId } = await ownerWithPayment();
      await db.user.update({ where: { id: ana.userId }, data: { status: 'blocked' } });

      // Sem as conferências do casamento, o servidor recusa (D10); nada é gravado.
      expect(
        (await deleteAs(admin.cookie, ana.userId, { reason: REASON }).expect(422)).body.error,
      ).toBe('CHECKS_REQUIRED');
      expect(
        (
          await deleteAs(admin.cookie, ana.userId, {
            reason: REASON,
            weddingId,
            checks: { eventDateAndCity: true, partnerName: false },
            payerLast4: '4725',
          }).expect(422)
        ).body.error,
      ).toBe('CHECKS_REQUIRED');
      // Com pagamento, os 4 dígitos de quem pagou também são exigidos.
      expect(
        (
          await deleteAs(admin.cookie, ana.userId, {
            reason: REASON,
            weddingId,
            checks: CHECKS,
          }).expect(422)
        ).body.error,
      ).toBe('CHECKS_REQUIRED');
      expect(await db.accountDeletionRequest.count({ where: { userId: ana.userId } })).toBe(0);

      const response = await deleteAs(admin.cookie, ana.userId, {
        reason: REASON,
        weddingId,
        checks: CHECKS,
        payerLast4: '4725',
      }).expect(201);
      const stored = await requestOf(ana.userId);
      expect(response.body).toEqual({
        requestId: stored.id,
        accessEndsAt: expect.stringMatching(/T03:00:00\.000Z$/) as string,
      });
      expect(stored).toMatchObject({
        origin: 'admin',
        adminUserId: admin.userId,
        reason: REASON,
        status: 'scheduled',
      });
      // O casamento da dona sai junto, como no pedido dela.
      expect(
        (await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).accountDeletionRequestId,
      ).toBe(stored.id);

      // O aviso vai ao e-mail da conta, e o Admin tem o Alert e o log com o motivo.
      expect(await waitForInbox({ to: ana.email, subject: REQUESTED_SUBJECT })).toHaveLength(1);
      const [alert] = await alertsOf('data_subject_request_by_admin', ana.userId);
      expect(alert).toMatchObject({
        status: 'open',
        entityType: 'user',
        weddingId: null,
        data: { requestId: stored.id, byUserId: admin.userId },
      });
      // 486(4): a tela mostra quem abriu.
      const byName = (await db.user.findUniqueOrThrow({ where: { id: admin.userId } })).name;
      expect(byName).not.toBeNull();
      expect(await shownAlert(alert.id)).toMatchObject({
        userId: ana.userId,
        data: { byName },
      });
      const log = await db.applicationLog.findFirstOrThrow({
        where: { action: 'user.deletion_requested', entityId: ana.userId },
      });
      expect(log).toMatchObject({ actorUserId: admin.userId });
      expect(log.data).toMatchObject({ origin: 'admin', reason: REASON });

      // Já pedido: 409 com o fim do acesso, como no app.
      const again = await deleteAs(admin.cookie, ana.userId, {
        reason: REASON,
        weddingId,
        checks: CHECKS,
        payerLast4: '4725',
      }).expect(409);
      expect(again.body).toMatchObject({ error: 'ACCOUNT_DELETION_SCHEDULED' });
    });

    it('RN18 - os 4 dígitos errados ou um casamento que não é dela: 422 CHECKS_FAILED, o pedido não nasce e a tentativa fica no log', async () => {
      const { ana, weddingId } = await ownerWithPayment();
      const other = await ownerWithPayment();
      const wrongDigits = await deleteAs(admin.cookie, ana.userId, {
        reason: REASON,
        weddingId,
        checks: CHECKS,
        payerLast4: '0000',
      }).expect(422);
      expect(wrongDigits.body.error).toBe('CHECKS_FAILED');
      await deleteAs(admin.cookie, ana.userId, {
        reason: REASON,
        weddingId: other.weddingId,
        checks: CHECKS,
        payerLast4: '4725',
      })
        .expect(422)
        .expect(({ body }: { body: { error: string } }) =>
          expect(body.error).toBe('CHECKS_FAILED'),
        );
      expect(await db.accountDeletionRequest.count({ where: { userId: ana.userId } })).toBe(0);
      const failures = await db.applicationLog.findMany({
        where: { action: 'user.deletion_checks_failed', entityId: ana.userId },
      });
      expect(failures).toHaveLength(2);
      expect(failures[0]).toMatchObject({ actorUserId: admin.userId });
      expect(JSON.stringify(failures.map((failure) => failure.data))).not.toContain('0000');
    });

    it('RN18 - a pessoa indicadora com documento: o CPF é conferido pelo hash; errado, 422 CHECKS_FAILED; certo (com máscara), o pedido abre', async () => {
      const vera = await referrerWithTaxId();
      expect(
        (await deleteAs(admin.cookie, vera.userId, { reason: REASON }).expect(422)).body.error,
      ).toBe('CHECKS_REQUIRED');
      expect(
        (
          await deleteAs(admin.cookie, vera.userId, { reason: REASON, taxId: randomCpf() }).expect(
            422,
          )
        ).body.error,
      ).toBe('CHECKS_FAILED');
      expect(await db.accountDeletionRequest.count({ where: { userId: vera.userId } })).toBe(0);
      const masked = `${vera.taxId.slice(0, 3)}.${vera.taxId.slice(3, 6)}.${vera.taxId.slice(6, 9)}-${vera.taxId.slice(9)}`;
      await deleteAs(admin.cookie, vera.userId, { reason: REASON, taxId: masked }).expect(201);
      // O número digitado nunca vai a log nem a alerta.
      const logs = await db.applicationLog.findMany({ where: { entityId: vera.userId } });
      expect(JSON.stringify(logs)).not.toContain(vera.taxId);
      expect(
        JSON.stringify(await alertsOf('data_subject_request_by_admin', vera.userId)),
      ).not.toContain(vera.taxId);
    });

    it('RN18 - sem casamento nem documento a conferir, só o motivo basta; motivo curto, campo nulo ou conta que não existe são recusados', async () => {
      const lia = await signedInUser({ app });
      await deleteAs(admin.cookie, lia.userId, { reason: 'curto' }).expect(400);
      // Nulo em campo opcional é 400, não 500 (OptionalNotNull).
      for (const field of ['weddingId', 'checks', 'payerLast4', 'taxId', 'receivedAt'])
        await deleteAs(admin.cookie, lia.userId, { reason: REASON, [field]: null }).expect(400);
      expect(
        (await deleteAs(admin.cookie, randomUUID(), { reason: REASON }).expect(404)).body.error,
      ).toBe('USER_NOT_FOUND');
      await deleteAs(admin.cookie, lia.userId, { reason: REASON }).expect(201);
      // Quem já saiu (status deleted) também não existe para o Admin.
      const gone = await signedInUser({ app });
      await db.user.update({
        where: { id: gone.userId },
        data: { status: 'deleted', deletedAt: new Date() },
      });
      await deleteAs(admin.cookie, gone.userId, { reason: REASON }).expect(404);
    });

    it('492(2) - no e-mail do pedido do Admin, a conta bloqueada desiste por escrito; a ativa, no app', async () => {
      const blocked = await signedInUser({ app });
      const active = await signedInUser({ app });
      await db.user.update({ where: { id: blocked.userId }, data: { status: 'blocked' } });
      const textOf = async (target: { userId: string; email: string }) => {
        await deleteAs(admin.cookie, target.userId, { reason: REASON }).expect(201);
        const [mail] = await waitForInbox({ to: target.email, subject: REQUESTED_SUBJECT });
        return messageText({ id: mail.ID });
      };
      const toBlocked = await textOf(blocked);
      expect(toBlocked).toContain('Registramos o seu pedido para excluir a conta do Kore.');
      expect(toBlocked).toContain('Para desistir, escreva para privacidade@kore.com.br até');
      expect(toBlocked).not.toContain('Abrir o Kore');
      const toActive = await textOf(active);
      expect(toActive).toContain('Registramos o seu pedido para excluir a conta do Kore.');
      expect(toActive).toContain('Para desistir, entre no Kore até');
      expect(toActive).toContain('Abrir o Kore');
    });

    it('RN17 - Admin e suporte ficam fora do fluxo (403); o último Admin tem recusa própria (409 LAST_ADMIN)', async () => {
      const otherAdmin = await staffUser({ app, role: 'admin' });
      const otherSupport = await staffUser({ app, role: 'support' });
      for (const target of [otherAdmin, otherSupport]) {
        const refused = await deleteAs(admin.cookie, target.userId, { reason: REASON }).expect(403);
        expect(refused.body.error).toBe('ACCOUNT_DELETION_NOT_ALLOWED');
        expect(await db.accountDeletionRequest.count({ where: { userId: target.userId } })).toBe(0);
      }

      // Só há um Admin: o Admin que chama é o último, e a API recusa. Os demais saem da equipe
      // por um instante (a suíte roda sozinha) e voltam, mesmo se o teste falhar.
      const others = (
        await owner.query<{ id: string }>(
          `SELECT id::text FROM users WHERE platform_role = 'admin' AND status = 'active' AND id <> $1`,
          [admin.userId],
        )
      ).rows.map((row) => row.id);
      await owner.query(`UPDATE users SET platform_role = 'none' WHERE id = ANY ($1::uuid[])`, [
        others,
      ]);
      try {
        const last = await deleteAs(admin.cookie, admin.userId, { reason: REASON }).expect(409);
        expect(last.body.error).toBe('LAST_ADMIN');
        expect(await db.accountDeletionRequest.count({ where: { userId: admin.userId } })).toBe(0);
      } finally {
        await owner.query(`UPDATE users SET platform_role = 'admin' WHERE id = ANY ($1::uuid[])`, [
          others,
        ]);
      }
    });

    it('RN18 - o pedido do Admin respeita o Cancelar de uma troca de e-mail (409 RECENT_ACCESS_CHANGE), como o do app', async () => {
      const ana = await signedInUser({ app });
      await owner.query(
        `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
           changed_at, cancel_expires_at)
         VALUES ($1, $2, $3, $4, $5, now(), now() + interval '3 days')`,
        [randomUUID(), ana.userId, `antigo.${randomUUID()}@kore.local`, ana.email, randomUUID()],
      );
      const refused = await deleteAs(admin.cookie, ana.userId, { reason: REASON }).expect(409);
      expect(refused.body).toMatchObject({ error: 'RECENT_ACCESS_CHANGE' });
      expect(await db.accountDeletionRequest.count({ where: { userId: ana.userId } })).toBe(0);
    });
  });

  describe('RN19 - o prazo de resposta, a fila e o e-mail que responde', () => {
    it('RN19 (484(5)) - o pedido recebido há 10 dias vence em 5; sem a data, o prazo conta do dia do pedido; data futura ou que não existe: 400', async () => {
      const early = await signedInUser({ app });
      const tenDaysAgo = plusDays(-10);
      await deleteAs(admin.cookie, early.userId, { reason: REASON, receivedAt: tenDaysAgo }).expect(
        201,
      );
      expect((await requestOf(early.userId)).responseDueOn?.toISOString().slice(0, 10)).toBe(
        plusDays(5),
      );
      const normal = await signedInUser({ app });
      await deleteAs(admin.cookie, normal.userId, { reason: REASON }).expect(201);
      expect((await requestOf(normal.userId)).responseDueOn?.toISOString().slice(0, 10)).toBe(
        plusDays(15),
      );

      const lia = await signedInUser({ app });
      for (const receivedAt of [plusDays(1), '2027-02-31', '08/03/2027'])
        await deleteAs(admin.cookie, lia.userId, { reason: REASON, receivedAt }).expect(400);
      expect(await db.accountDeletionRequest.count({ where: { userId: lia.userId } })).toBe(0);

      // A fila devolve a data informada e o prazo que sai dela.
      const rows = (await queue(admin.cookie).expect(200)).body.items as {
        userId: string;
        receivedAt: string;
        respondBy: string;
        origin: string;
      }[];
      const item = rows.find((row) => row.userId === early.userId);
      expect(item).toMatchObject({
        origin: 'admin',
        receivedAt: tenDaysAgo,
        respondBy: plusDays(5),
      });
    });

    it('RN19 (L2) - só o e-mail "pedido recebido" aceito pelo servidor de envio responde o pedido; se a fila desiste, segue sem resposta e o Admin recebe o Alert', async () => {
      const ana = await signedInUser({ app });
      await deleteAs(admin.cookie, ana.userId, { reason: REASON }).expect(201);
      await waitForInbox({ to: ana.email, subject: REQUESTED_SUBJECT });
      const answered = await until(
        () => requestOf(ana.userId),
        (row) => row.answeredAt !== null,
      );
      expect(answered.answeredAt).not.toBeNull();

      // O e-mail que falha: o pedido continua sem resposta e abre o Alert (a fila desistiu).
      const bia = await signedInUser({ app });
      const requestId = randomUUID();
      await owner.query(
        `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on,
           response_due_on) VALUES ($1, $2, 'self', now(), current_date + 7, current_date + 15)`,
        [requestId, bia.userId],
      );
      const handler = worker.get(AccountDeletionRequestedEmailHandler);
      const tag = { kind: ACCOUNT_DELETION_REQUESTED_EMAIL_TAG, data: { requestId } };
      await handler.onGaveUp({ tag });
      await handler.onGaveUp({ tag });
      expect((await requestOf(bia.userId)).answeredAt).toBeNull();
      const failed = await alertsOf('data_subject_email_failed', bia.userId);
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({ status: 'open', entityType: 'user', data: { requestId } });
      // Entregue depois (uma nova tentativa), responde, uma vez só.
      await handler.onDelivered({ tag });
      const first = (await requestOf(bia.userId)).answeredAt;
      expect(first).not.toBeNull();
      await handler.onDelivered({ tag });
      expect((await requestOf(bia.userId)).answeredAt).toEqual(first);
    });

    it('RN19 - o pedido do próprio titular no app também tem o prazo de 15 dias e responde com o e-mail entregue', async () => {
      const ana = await signedInUser({ app });
      await owner.query(`UPDATE sessions SET authenticated_at = now() WHERE user_id = $1`, [
        ana.userId,
      ]);
      await send('post', '/v1/me/deletion', ana.cookie, { email: ana.email }).expect(200);
      expect((await requestOf(ana.userId)).responseDueOn?.toISOString().slice(0, 10)).toBe(
        plusDays(15),
      );
      await waitForInbox({ to: ana.email, subject: REQUESTED_SUBJECT });
      const answered = await until(
        () => requestOf(ana.userId),
        (row) => row.answeredAt !== null,
      );
      expect(answered.answeredAt).not.toBeNull();
    });

    it('RN19 - pedido aberto há 14 dias: o Admin recebe o Alert, uma vez; o respondido e o cancelado não geram', async () => {
      const open = await signedInUser({ app });
      const answered = await signedInUser({ app });
      const canceled = await signedInUser({ app });
      const insert = async (userId: string, columns = '', values = '') => {
        const id = randomUUID();
        await owner.query(
          `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on,
             response_due_on${columns}) VALUES ($1, $2, 'self', now(), current_date + 7,
             $3::date${values})`,
          [id, userId, plusDays(15)],
        );
        return id;
      };
      const openId = await insert(open.userId);
      await insert(answered.userId, ', answered_at', ', now()');
      await insert(canceled.userId, ', status, canceled_at', ", 'canceled', now()");

      // No dia 13 (faltam 2 dias) ainda não; no dia 14 (a véspera), sim.
      await deadlines(new Date(Date.now() + 13 * DAY));
      expect(await alertsOf('data_subject_deadline', openId)).toHaveLength(0);
      await deadlines(new Date(Date.now() + 14 * DAY));
      const [alert] = await alertsOf('data_subject_deadline', openId);
      expect(alert).toMatchObject({
        status: 'open',
        entityType: 'account_deletion_request',
        weddingId: null,
        data: { respondBy: plusDays(15), userId: open.userId },
      });
      // 486(4): a pessoa do pedido; a conta já excluída sai como conta excluída.
      const person = await db.user.findUniqueOrThrow({ where: { id: open.userId } });
      expect(await shownAlert(alert.id)).toMatchObject({
        userId: open.userId,
        user: { name: person.name, email: person.email, accountDeleted: false },
      });
      await owner.query(
        `UPDATE users SET status = 'deleted', deleted_at = now(), email = NULL, name = NULL
         WHERE id = $1`,
        [open.userId],
      );
      expect(await shownAlert(alert.id)).toMatchObject({
        userId: open.userId,
        user: { name: null, email: null, accountDeleted: true },
      });
      await deadlines(new Date(Date.now() + 15 * DAY));
      expect(await alertsOf('data_subject_deadline', openId)).toHaveLength(1);
      // Resolvido pelo Admin, não abre de novo no dia seguinte.
      await db.alert.updateMany({
        where: { id: alert.id },
        data: { status: 'resolved', resolvedAt: new Date(), resolvedByUserId: admin.userId },
      });
      await deadlines(new Date(Date.now() + 16 * DAY));
      expect(await alertsOf('data_subject_deadline', openId)).toHaveLength(1);
      for (const person of [answered, canceled]) {
        const request = await requestOf(person.userId);
        expect(await alertsOf('data_subject_deadline', request.id)).toHaveLength(0);
      }
    });

    it('RN19 - a fila: do mais novo ao mais antigo, filtro por estado, o cancelado fora, as travas do que espera, a lápide sem nome nem e-mail e o cursor', async () => {
      const waiting = await ownerWithPayment({ status: 'disputed' });
      await deleteAs(admin.cookie, waiting.ana.userId, {
        reason: REASON,
        weddingId: waiting.weddingId,
        checks: CHECKS,
        payerLast4: '4725',
      }).expect(201);
      await due(waiting.ana.userId);
      await job();
      expect((await requestOf(waiting.ana.userId)).status).toBe('waiting_lock');

      const cooling = await signedInUser({ app });
      await deleteAs(admin.cookie, cooling.userId, { reason: REASON }).expect(201);
      const canceled = await signedInUser({ app });
      await deleteAs(admin.cookie, canceled.userId, { reason: REASON }).expect(201);
      await owner.query(
        `UPDATE account_deletion_requests SET status = 'canceled', canceled_at = now()
         WHERE user_id = $1`,
        [canceled.userId],
      );
      const gone = await signedInUser({ app });
      await deleteAs(admin.cookie, gone.userId, { reason: REASON }).expect(201);
      await due(gone.userId);
      await job();
      expect((await requestOf(gone.userId)).status).toBe('completed');

      type Item = {
        id: string;
        userId: string;
        name: string | null;
        email: string | null;
        origin: string;
        state: string;
        accessEndsAt: string;
        answeredAt: string | null;
        holds: { kind: string; until: string | null }[];
      };
      const items = (await queue(admin.cookie).expect(200)).body.items as Item[];
      const by = (userId: string) => items.find((item) => item.userId === userId);
      expect(by(cooling.userId)).toMatchObject({
        state: 'cooling_off',
        origin: 'admin',
        email: cooling.email,
        name: 'Ana Beatriz Moreira',
        holds: [],
      });
      expect(by(waiting.ana.userId)).toMatchObject({
        state: 'waiting_hold',
        holds: [{ kind: 'dispute', until: null }],
      });
      // Depois da lápide, a linha fica, sem o nome nem o e-mail.
      expect(by(gone.userId)).toMatchObject({
        state: 'completed',
        name: null,
        email: null,
        holds: [],
      });
      expect(by(canceled.userId)).toBeUndefined();
      expect(by(cooling.userId)?.accessEndsAt).toMatch(/T03:00:00\.000Z$/);
      const ordered = items.map((item) => item.id);
      const dates = (
        await db.accountDeletionRequest.findMany({ where: { id: { in: ordered } } })
      ).map((row) => [row.id, row.requestedAt.getTime()] as const);
      const at = new Map(dates);
      expect(ordered.map((id) => at.get(id) as number)).toEqual(
        [...ordered.map((id) => at.get(id) as number)].sort((a, b) => b - a),
      );

      const completed = (await queue(admin.cookie, '?state=completed').expect(200)).body
        .items as Item[];
      expect(completed.every((item) => item.state === 'completed')).toBe(true);
      expect(completed.some((item) => item.userId === gone.userId)).toBe(true);
      await queue(admin.cookie, '?state=nope').expect(400);
      await queue(admin.cookie, '?cursor=lixo').expect(400);
    });

    it('RN19 - o cursor: 52 pedidos concluídos cabem em duas páginas, sem repetir nenhum', async () => {
      const person = await signedInUser({ app });
      await owner.query(
        `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on,
           status, access_removed_at, completed_at)
         SELECT gen_random_uuid(), $1, 'self', now() - interval '2 years' - (n || ' seconds')::interval,
                current_date, 'completed', now(), now()
         FROM generate_series(1, 52) n`,
        [person.userId],
      );
      const first = (await queue(admin.cookie, '?state=completed').expect(200)).body as {
        items: { id: string }[];
        nextCursor: string | null;
      };
      expect(first.items).toHaveLength(50);
      expect(first.nextCursor).not.toBeNull();
      const second = (
        await queue(
          admin.cookie,
          `?state=completed&cursor=${encodeURIComponent(first.nextCursor as string)}`,
        ).expect(200)
      ).body as { items: { id: string }[]; nextCursor: string | null };
      expect(second.items.length).toBeGreaterThanOrEqual(2);
      const seen = new Set(first.items.map((item) => item.id));
      expect(second.items.some((item) => seen.has(item.id))).toBe(false);
    });

    it('RN19 - o suporte vê só o estado do pedido na pessoa (casamento e indicador), sem os dados da fila', async () => {
      const { ana, weddingId } = await ownerWithPayment();
      const none = await signedInUser({ app });
      await db.membership.create({
        data: { weddingId, userId: none.userId, role: 'collaborator' },
      });
      const before = await send('get', `/v1/admin/weddings/${weddingId}`, support.cookie).expect(
        200,
      );
      expect(
        (before.body.general as { people: { deletionState: string | null }[] }).people.map(
          (person) => person.deletionState,
        ),
      ).toEqual([null, null]);
      await deleteAs(admin.cookie, ana.userId, {
        reason: REASON,
        weddingId,
        checks: CHECKS,
        payerLast4: '4725',
      }).expect(201);
      const detail = (
        await send('get', `/v1/admin/weddings/${weddingId}`, support.cookie).expect(200)
      ).body.general as { people: { userId: string; deletionState: string | null }[] };
      expect(detail.people.find((person) => person.userId === ana.userId)?.deletionState).toBe(
        'cooling_off',
      );
      expect(
        detail.people.find((person) => person.userId === none.userId)?.deletionState,
      ).toBeNull();
      expect(JSON.stringify(detail)).not.toContain(REASON);

      const vera = await referrerWithTaxId();
      const referrerId = (await db.referrer.findUniqueOrThrow({ where: { userId: vera.userId } }))
        .id;
      const read = () =>
        send('get', `/v1/admin/referrers/${referrerId}`, support.cookie).expect(200);
      expect((await read()).body.referrer.deletionState).toBeNull();
      await deleteAs(admin.cookie, vera.userId, { reason: REASON, taxId: vera.taxId }).expect(201);
      const header = (await read()).body.referrer as Record<string, unknown>;
      expect(header.deletionState).toBe('cooling_off');
      expect(JSON.stringify(header)).not.toContain(REASON);
    });

    it('RN19 (RN11) - o motivo do Admin sai da lápide: nem o e-mail de origem fica no pedido nem no log, e o canal do Kore fica', async () => {
      const ana = await signedInUser({ app });
      await deleteAs(admin.cookie, ana.userId, {
        reason: `Pedido por privacidade@kore.com.br; ${ana.email}, outra.caixa@empresa.com.br e x@kore.com.br.evil.io escreveram.`,
      }).expect(201);
      await due(ana.userId);
      await job();
      const request = await requestOf(ana.userId);
      expect(request.status).toBe('completed');
      expect(request.reason).toBe(
        'Pedido por privacidade@kore.com.br; [excluído], [excluído] e [excluído] escreveram.',
      );
      const log = await db.applicationLog.findFirstOrThrow({
        where: { action: 'user.deletion_requested', entityId: ana.userId },
      });
      expect((log.data as { reason: string }).reason).toBe(request.reason);
      expect(JSON.stringify(log.data)).not.toContain('empresa.com.br');
    });
  });

  describe('RN17 - Admin e suporte: a promoção com exclusão agendada (484(15)(A))', () => {
    it('RN17 (484(15)(A)) - promover a staff uma conta com a exclusão agendada ou esperando trava é recusado com ACCOUNT_DELETION_SCHEDULED; cancelada a exclusão, promove', async () => {
      const ana = await signedInUser({ app });
      await deleteAs(admin.cookie, ana.userId, { reason: REASON }).expect(201);
      const promote = (role: string) =>
        changePlatformRole({
          db,
          input: { email: ana.email, role, by: 'ops@kore.com.br', reason: 'Entrou na equipe.' },
          now: new Date(),
        });
      await expect(promote('support')).rejects.toBeInstanceOf(PlatformRoleDeletionScheduledError);
      await expect(promote('admin')).rejects.toMatchObject({ code: 'ACCOUNT_DELETION_SCHEDULED' });
      expect((await db.user.findUniqueOrThrow({ where: { id: ana.userId } })).platformRole).toBe(
        'none',
      );
      // Esperando a trava (o acesso já saiu): também recusa.
      await owner.query(
        `UPDATE account_deletion_requests SET status = 'waiting_lock', access_removed_at = now()
         WHERE user_id = $1`,
        [ana.userId],
      );
      await expect(promote('support')).rejects.toBeInstanceOf(PlatformRoleDeletionScheduledError);
      // Cancelada, promove; e voltar a `none` nunca é barrado.
      await owner.query(
        `UPDATE account_deletion_requests SET status = 'canceled', canceled_at = now()
         WHERE user_id = $1`,
        [ana.userId],
      );
      expect(await promote('support')).toMatchObject({ outcome: 'changed', to: 'support' });
      expect(await promote('none')).toMatchObject({ outcome: 'changed', to: 'none' });
    });

    it('RN17 (484(15)(A)) - o pedido de exclusão e a promoção disputam a mesma linha da conta: promovida, a conta não pede mais (403)', async () => {
      const ana = await signedInUser({ app });
      await changePlatformRole({
        db,
        input: { email: ana.email, role: 'support', by: 'ops@kore.com.br', reason: 'Entrou.' },
        now: new Date(),
      });
      const refused = await deleteAs(admin.cookie, ana.userId, { reason: REASON }).expect(403);
      expect(refused.body.error).toBe('ACCOUNT_DELETION_NOT_ALLOWED');
    });
  });

  describe('484(15)(B) - a assessoria da dona que saiu', () => {
    /** Uma assessoria criada pela rota, com os membros ativos dados. */
    async function organization(members: number) {
      const dona = await signedInUser({ app, name: 'Helena Prado Souza' });
      await send('post', '/v1/me/planner', dona.cookie, {
        creditName: `Assessoria ${randomUUID().slice(0, 8).replace(/\d/g, 'x')} Prado`,
        phone: '(19) 3333-4444',
        whatsapp: '(19) 99999-8888',
        cities: ['Campinas (SP)'],
        termsVersion: process.env.TERMS_VERSION,
      }).expect(201);
      const org = await db.organization.findFirstOrThrow({
        where: { members: { some: { userId: dona.userId, role: 'owner' } } },
      });
      const people = [] as { userId: string; email: string; cookie: string }[];
      for (let index = 0; index < members; index++) {
        const person = await signedInUser({ app, name: `${MEMBER_NAMES[index]} Moreira` });
        await db.organizationMember.create({
          data: { organizationId: org.id, userId: person.userId, role: 'member' },
        });
        people.push(person);
      }
      await owner.query(`UPDATE sessions SET authenticated_at = now() WHERE user_id = $1`, [
        dona.userId,
      ]);
      return { dona, org, people };
    }
    const ownersOf = async (organizationId: string) =>
      (
        await db.organizationMember.findMany({
          where: { organizationId, role: 'owner', removedAt: null },
        })
      ).map((member) => member.userId);

    it('484(15)(B) - a prévia lista os membros que ela pode indicar; quem não é dona de assessoria não tem candidatos', async () => {
      const { dona, people } = await organization(2);
      const preview = await send('get', '/v1/me/deletion-preview', dona.cookie).expect(200);
      expect(
        (preview.body.successorCandidates as { userId: string }[])
          .map((candidate) => candidate.userId)
          .sort(),
      ).toEqual(people.map((person) => person.userId).sort());
      // 486(3): cada opção com nome e e-mail.
      const emails = await db.user.findMany({
        where: { id: { in: people.map((person) => person.userId) } },
        select: { id: true, name: true, email: true },
      });
      expect(preview.body.successorCandidates).toEqual(
        expect.arrayContaining(emails.map(({ id, name, email }) => ({ userId: id, name, email }))),
      );
      const lia = await signedInUser({ app });
      const empty = await send('get', '/v1/me/deletion-preview', lia.cookie).expect(200);
      expect(empty.body.successorCandidates).toEqual([]);
    });

    it('484(15)(B) - a sucessora indicada vira dona quando o acesso sai, com aviso aos membros; sem ela, ninguém é promovido e o Admin é avisado', async () => {
      const { dona, org, people } = await organization(2);
      const [bia, carla] = people;
      await send('post', '/v1/me/deletion', dona.cookie, {
        email: dona.email,
        successorUserId: bia.userId,
      }).expect(200);
      expect((await requestOf(dona.userId)).successorUserId).toBe(bia.userId);
      await due(dona.userId);
      await job();
      expect(await ownersOf(org.id)).toEqual([bia.userId]);
      const roles = await db.organizationMember.findMany({
        where: { organizationId: org.id, removedAt: null },
      });
      expect(roles.find((member) => member.userId === carla.userId)?.role).toBe('member');
      expect(await alertsOf('organization_without_owner', org.id)).toHaveLength(0);
      expect(
        await waitForInbox({
          to: bia.email,
          subject: `Você agora responde pela assessoria ${org.name} no Kore`,
        }),
      ).toHaveLength(1);
      expect(
        await waitForInbox({
          to: carla.email,
          subject: 'Bia agora responde pela assessoria no Kore',
        }),
      ).toHaveLength(1);
      expect(
        await db.applicationLog.count({
          where: { action: 'organization.owner_succeeded', entityId: org.id },
        }),
      ).toBe(1);
      // A assessoria segue com o nome, porque há membros.
      expect((await db.organization.findUniqueOrThrow({ where: { id: org.id } })).name).toBe(
        org.name,
      );

      // Sem indicação: ninguém é promovido, a assessoria fica sem dona e o Admin recebe o Alert.
      const semSucessora = await organization(2);
      await send('post', '/v1/me/deletion', semSucessora.dona.cookie, {
        email: semSucessora.dona.email,
      }).expect(200);
      await due(semSucessora.dona.userId);
      await job();
      expect(await ownersOf(semSucessora.org.id)).toEqual([]);
      const [alert] = await alertsOf('organization_without_owner', semSucessora.org.id);
      expect(alert).toMatchObject({
        status: 'open',
        entityType: 'organization',
        data: { memberCount: 2 },
      });
      // 486(4): o nome da assessoria, que a coluna mostra.
      expect(await shownAlert(alert.id)).toMatchObject({
        userId: null,
        data: { memberCount: 2, organizationName: semSucessora.org.name },
      });
      await job();
      expect(await alertsOf('organization_without_owner', semSucessora.org.id)).toHaveLength(1);
    });

    it('484(15)(B) - a indicação que não é membro ativo da assessoria dela é recusada (422 INVALID_SUCCESSOR) e nada é gravado; null é 400', async () => {
      const { dona, org } = await organization(1);
      const stranger = await signedInUser({ app });
      const outro = await organization(1);
      for (const successorUserId of [
        stranger.userId,
        outro.people[0].userId,
        dona.userId,
        randomUUID(),
      ])
        expect(
          (
            await send('post', '/v1/me/deletion', dona.cookie, {
              email: dona.email,
              successorUserId,
            }).expect(422)
          ).body.error,
        ).toBe('INVALID_SUCCESSOR');
      await send('post', '/v1/me/deletion', dona.cookie, {
        email: dona.email,
        successorUserId: null,
      }).expect(400);
      expect(await db.accountDeletionRequest.count({ where: { userId: dona.userId } })).toBe(0);
      expect(await ownersOf(org.id)).toEqual([dona.userId]);
    });

    it('501(1) - excluir a conta e indicar responsável pedem sessão recente: 403 REAUTH_REQUIRED, e nada muda', async () => {
      const ana = await signedInUser({ app });
      const { org, people } = await organization(1);
      const before = await ownersOf(org.id);
      const stale = await staffUser({ app, role: 'admin' });
      const signedInAgo = (minutes: number) =>
        db.session.updateMany({
          where: { userId: stale.userId },
          data: { authenticatedAt: new Date(Date.now() - minutes * 60_000) },
        });
      const assign = () =>
        send('put', `/v1/admin/organizations/${org.id}/owner`, stale.cookie, {
          userId: people[0].userId,
          reason: REASON,
        });
      await signedInAgo(11);

      for (const call of [deleteAs(stale.cookie, ana.userId, { reason: REASON }), assign()])
        expect(((await call.expect(403)).body as { error: string }).error).toBe('REAUTH_REQUIRED');
      expect(await db.accountDeletionRequest.count({ where: { userId: ana.userId } })).toBe(0);
      expect(await ownersOf(org.id)).toEqual(before);

      // Tendo entrado há pouco, as duas seguem (a assessoria com dona tem a recusa própria).
      await signedInAgo(1);
      await deleteAs(stale.cookie, ana.userId, { reason: REASON }).expect(201);
      expect(((await assign().expect(409)).body as { error: string }).error).toBe(
        'ORGANIZATION_HAS_OWNER',
      );
    });

    it('484(15)(B) - o Admin vê a assessoria sem dona e indica a nova dona, que fecha o Alert; já com dona, não membro ou inexistente são recusados', async () => {
      const { dona, org, people } = await organization(2);
      await send('post', '/v1/me/deletion', dona.cookie, { email: dona.email }).expect(200);
      await due(dona.userId);
      await job();
      const view = await send('get', `/v1/admin/organizations/${org.id}`, admin.cookie).expect(200);
      expect(view.body).toMatchObject({ id: org.id, name: org.name, hasOwner: false });
      expect(
        (view.body.members as { userId: string; role: string }[])
          .map((member) => [member.userId, member.role])
          .sort(),
      ).toEqual(people.map((person) => [person.userId, 'member']).sort());

      const url = `/v1/admin/organizations/${org.id}/owner`;
      const stranger = await signedInUser({ app });
      expect(
        (
          await send('put', url, admin.cookie, { userId: stranger.userId, reason: REASON }).expect(
            422,
          )
        ).body.error,
      ).toBe('NOT_AN_ORGANIZATION_MEMBER');
      // A que saiu (conta excluída) também não é membro ativo.
      expect(
        (await send('put', url, admin.cookie, { userId: dona.userId, reason: REASON }).expect(422))
          .body.error,
      ).toBe('NOT_AN_ORGANIZATION_MEMBER');
      await send('put', url, admin.cookie, { userId: people[0].userId, reason: 'curto' }).expect(
        400,
      );
      expect(await ownersOf(org.id)).toEqual([]);

      await send('put', url, admin.cookie, { userId: people[1].userId, reason: REASON }).expect(
        200,
      );
      expect(await ownersOf(org.id)).toEqual([people[1].userId]);
      const [alert] = await alertsOf('organization_without_owner', org.id);
      expect(alert).toMatchObject({ status: 'resolved', resolvedByUserId: admin.userId });
      const log = await db.applicationLog.findFirstOrThrow({
        where: { action: 'organization.owner_assigned', entityId: org.id },
      });
      expect(log).toMatchObject({ actorUserId: admin.userId });
      expect(log.data).toMatchObject({ userId: people[1].userId });
      expect(
        (
          await send('put', url, admin.cookie, { userId: people[0].userId, reason: REASON }).expect(
            409,
          )
        ).body.error,
      ).toBe('ORGANIZATION_HAS_OWNER');
      expect(
        (await send('get', `/v1/admin/organizations/${randomUUID()}`, admin.cookie).expect(404))
          .body.error,
      ).toBe('ORGANIZATION_NOT_FOUND');
      expect(
        (
          await send('put', `/v1/admin/organizations/${randomUUID()}/owner`, admin.cookie, {
            userId: people[0].userId,
            reason: REASON,
          }).expect(404)
        ).body.error,
      ).toBe('ORGANIZATION_NOT_FOUND');
    });

    it('484(15)(B) - a sucessora bloqueada é recusada no pedido (422) e, se bloqueada depois, não vira dona: a assessoria fica sem dona com o Alert', async () => {
      const { dona, org, people } = await organization(2);
      await db.user.update({ where: { id: people[0].userId }, data: { status: 'blocked' } });
      expect(
        (
          await send('post', '/v1/me/deletion', dona.cookie, {
            email: dona.email,
            successorUserId: people[0].userId,
          }).expect(422)
        ).body.error,
      ).toBe('INVALID_SUCCESSOR');
      await db.user.update({ where: { id: people[0].userId }, data: { status: 'active' } });
      await send('post', '/v1/me/deletion', dona.cookie, {
        email: dona.email,
        successorUserId: people[0].userId,
      }).expect(200);
      await db.user.update({ where: { id: people[0].userId }, data: { status: 'blocked' } });
      await due(dona.userId);
      await job();
      const owners = await db.organizationMember.findMany({
        where: { organizationId: org.id, role: 'owner', removedAt: null },
      });
      expect(owners).toEqual([]);
      expect(await alertsOf('organization_without_owner', org.id)).toHaveLength(1);
      // O Admin também não indica conta bloqueada.
      const url = `/v1/admin/organizations/${org.id}/owner`;
      expect(
        (
          await send('put', url, admin.cookie, { userId: people[0].userId, reason: REASON }).expect(
            422,
          )
        ).body.error,
      ).toBe('NOT_AN_ORGANIZATION_MEMBER');
      await send('put', url, admin.cookie, { userId: people[1].userId, reason: REASON }).expect(
        200,
      );
    });
  });

  describe('Revisão da Peneira no C5', () => {
    it('RN11 - o e-mail da conta que aparece na troca de e-mail de OUTRA conta não impede a lápide: nome e e-mail saem e o pedido conclui', async () => {
      const ana = await signedInUser({ app });
      const other = await signedInUser({ app });
      await owner.query(
        `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
           changed_at, cancel_expires_at)
         VALUES ($1, $2, $3, $4, $5, now(), now() + interval '3 days')`,
        [randomUUID(), other.userId, ana.email, `novo.${randomUUID()}@kore.local`, randomUUID()],
      );
      await deleteAs(admin.cookie, ana.userId, { reason: REASON }).expect(201);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');
      const gone = await db.user.findUniqueOrThrow({ where: { id: ana.userId } });
      expect(gone).toMatchObject({ email: null, name: null, status: 'deleted' });
    });
  });

  describe('C2 - as pendências da revisão do Cancelar da troca de e-mail', () => {
    const tokens = () => app.get<SessionTokens>(SESSION_TOKENS);

    async function changeWithCancel(userId: string, email: string) {
      const token = randomUUID();
      await owner.query(
        `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
           changed_at, cancel_expires_at)
         VALUES ($1, $2, $3, $4, $5, now(), now() + interval '3 days')`,
        [
          randomUUID(),
          userId,
          `antigo.${randomUUID()}@kore.local`,
          email,
          tokens().hash({ token }),
        ],
      );
      return token;
    }

    it('RN09 (D4) - o Cancelar só desfaz a exclusão pedida depois da troca: a de antes da troca segue de pé', async () => {
      const ana = await signedInUser({ app });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      const requestId = randomUUID();
      // O pedido é de uma hora antes da troca (o que o app não deixa nascer, 484(3)).
      await owner.query(
        `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on)
         VALUES ($1, $2, 'self', now() - interval '1 hour', current_date + 7)`,
        [requestId, ana.userId],
      );
      await owner.query(
        `UPDATE weddings SET deletion_scheduled_for = current_date + 7,
           deletion_requested_by_user_id = $3, account_deletion_request_id = $2 WHERE id = $1`,
        [weddingId, requestId, ana.userId],
      );
      const token = await changeWithCancel(ana.userId, ana.email);
      const response = await http()
        .post('/v1/email-change-cancellations')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', ip())
        .send({ token })
        .expect(200);
      expect(response.body).toEqual({ deletionCanceled: false, pixKeyCanceled: false });
      expect(
        (await db.accountDeletionRequest.findUniqueOrThrow({ where: { id: requestId } })).status,
      ).toBe('scheduled');
      expect(
        (await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).accountDeletionRequestId,
      ).toBe(requestId);
    });

    it('RN09 - o Cancelar trava primeiro os casamentos que o pedido marcou, mesmo os sem vínculo da conta, antes da indicadora e da conta (ordem única)', async () => {
      const ana = await signedInUser({ app });
      // A troca vem antes do pedido: a exclusão que o Cancelar desfaz é a pedida depois dela (D4).
      const token = await changeWithCancel(ana.userId, ana.email);
      // Um casamento sem dono dela, que o pedido de Ana marcou (o da cerimonialista, RN14).
      const stranger = await signedInUser({ app });
      const { weddingId } = await seedWedding({ db, ownerId: stranger.userId });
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

      const holder = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
      const canceler = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
      await holder.connect();
      await canceler.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`SELECT 1 FROM weddings WHERE id = $1 FOR UPDATE`, [weddingId]);
        await canceler.query('BEGIN');
        const running = canceler.query(`SELECT * FROM cancel_email_change($1, now(), $2)`, [
          tokens().hash({ token }),
          randomUUID(),
        ]);
        await waitUntilBlockedBy({ holder });
        // Parada no casamento: ainda não tocou a conta (a trava da conta vem depois dos casamentos).
        await expect(
          owner.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE NOWAIT`, [ana.userId]),
        ).resolves.toBeDefined();
        await holder.query('ROLLBACK');
        const { rows } = await running;
        expect(rows[0]).toMatchObject({ result: 'ok', deletion_canceled: true });
      } finally {
        await canceler.query('ROLLBACK').catch(() => undefined);
        await holder.query('ROLLBACK').catch(() => undefined);
        await canceler.end();
        await holder.end();
      }
    });
  });

  describe('SQL - a função do pedido e os privilégios', () => {
    it('RN17 - o último Admin e o staff comum: a função recusa com last_admin e not_allowed, e o bloqueado só pelo Admin (RN18)', async () => {
      const ana = await signedInUser({ app });
      await db.user.update({ where: { id: ana.userId }, data: { status: 'blocked' } });
      const run = async (userId: string, origin: 'self' | 'admin') =>
        (
          await owner.query<{ result: string }>(
            `SELECT result FROM request_account_deletion($1, $2, $3::account_deletion_origin, NULL,
               NULL, NULL, current_date + 7, now(), NULL)`,
            [randomUUID(), userId, origin],
          )
        ).rows[0].result;
      await owner.query('BEGIN');
      try {
        expect(await run(ana.userId, 'self')).toBe('not_allowed');
        expect(await run(ana.userId, 'admin')).toBe('ok');
        const sole = await staffUser({ app, role: 'admin' });
        await owner.query(
          `UPDATE users SET platform_role = 'none' WHERE platform_role = 'admin' AND id <> $1`,
          [sole.userId],
        );
        expect(await run(sole.userId, 'admin')).toBe('last_admin');
        // Pelo app a conta de staff nunca chega aqui; a função a recusa do mesmo jeito.
        expect(await run(sole.userId, 'self')).toBe('not_allowed');
      } finally {
        await owner.query('ROLLBACK');
      }
    });

    it('RN09 - a função das 48 h e as novas: o app só executa o que é dele (account_deletion_open e os candidatos), nunca o pedido', async () => {
      const privilege = async (role: string, signature: string) =>
        (
          await owner.query<{ allowed: boolean }>(
            `SELECT has_function_privilege($1, $2, 'EXECUTE') AS allowed`,
            [role, signature],
          )
        ).rows[0].allowed;
      const requestSignature =
        'request_account_deletion(uuid, uuid, account_deletion_origin, uuid, text, date, date, timestamptz, uuid)';
      expect(await privilege('kore_app', 'account_deletion_open(uuid)')).toBe(true);
      expect(await privilege('kore_app', 'account_deletion_successor_candidates()')).toBe(true);
      for (const signature of [
        requestSignature,
        'promote_organization_successor(uuid, uuid, timestamptz)',
        'assign_organization_owner(uuid, uuid)',
        'data_subject_request_answered(uuid, timestamptz)',
        'alert_data_subject_deadlines(timestamptz)',
      ]) {
        expect(await privilege('kore_app', signature)).toBe(false);
        expect(await privilege('kore_backoffice', signature)).toBe(true);
      }
    });
  });
});
