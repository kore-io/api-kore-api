import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import request from 'supertest';
import { CommissionEmails } from '@/modules/notifications/application/commission-emails.use-case';
import { PlannerDigest } from '@/modules/notifications/application/planner-digest.use-case';
import { RsvpEmails } from '@/modules/notifications/application/rsvp-emails.use-cases';
import { ExecuteAccountDeletions } from '@/modules/billing/application/account-deletion/execute-account-deletions.use-case';
import { PurgeOwnerlessWeddings } from '@/modules/access/application/weddings/purge-ownerless-weddings.use-case';
import { PurgeRetainedWeddings } from '@/modules/billing/application/wedding-lifecycle/purge-retained-weddings.use-case';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import {
  COMMISSION_EMAIL_STORE,
  type CommissionEmailStore,
} from '@/modules/notifications/application/ports/commission-email-store.port';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import { seedReferrer } from '../support/factories/referrers';
import { seedReferrerWedding, seedWedding } from '../support/factories/weddings';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';

const ORIGIN = 'http://localhost:5173';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const ip = () => `198.53.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

const SUBJECT = {
  eve: 'Amanhã você perde o acesso ao Kore',
  ended: 'Seu acesso ao Kore terminou',
  completed: 'Sua conta do Kore foi excluída',
  login: 'Seu código para entrar no Kore',
};

/**
 * O fim dos 7 dias da exclusão da conta: o acesso sai, as travas seguram a lápide e a
 * lápide apaga o que identifica a pessoa (Conta RN10 a RN13; decisões 471 e 484(8)).
 */
describe('Conta: fim dos 7 dias, travas e lápide (Conta RN10 a RN13; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  /** O dono das tabelas: só para simular a passagem do tempo e ler o que a RLS esconde. */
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
  const me = (cookie: string) => http().get('/v1/me').set('Cookie', cookie);
  const job = (now = new Date()) => worker.get(ExecuteAccountDeletions).execute({ now });
  /** O e-mail de login mais novo do endereço (a caixa também tem os avisos da exclusão). */
  const latestLoginEmailOf = async ({ to }: { to: string }) => {
    const [mail] = await inbox({ to, subject: SUBJECT.login });
    const { Text } = (await (
      await fetch(
        `${process.env.MAILPIT_API_URL ?? 'http://localhost:8025'}/api/v1/message/${mail.ID}`,
      )
    ).json()) as { Text: string };
    return { token: /token=([\w-]+)/.exec(Text)![1] };
  };
  const today = () => localDate({ at: new Date(), timezone: DEFAULT_TIMEZONE });
  const user = (id: string) => db.user.findUniqueOrThrow({ where: { id } });
  const wedding = (id: string) => db.wedding.findUniqueOrThrow({ where: { id } });
  const requestOf = (userId: string) =>
    db.accountDeletionRequest.findFirstOrThrow({ where: { userId } });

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
    await db.wedding.update({
      where: { id: weddingId },
      data: { status: 'published', contactEmail: ana.email },
    });
    return { ana, marcos, weddingId };
  }

  /** Um pagamento do casamento no estado dado, o que segura a lápide (Retenção RN06). */
  async function seedPayment({
    weddingId,
    ownerId,
    status,
    paidAt = new Date(Date.now() - 30 * DAY),
  }: {
    weddingId: string;
    ownerId: string;
    status: 'paid' | 'refund_requested' | 'disputed' | 'refunded';
    paidAt?: Date;
  }) {
    const id = randomUUID();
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
        createdByUserId: ownerId,
        paidAt,
        appliedAt: paidAt,
        cardLast4: '4242',
        ...(status === 'refund_requested' || status === 'refunded'
          ? { refundOrigin: 'couple' as const, refundRequestedAt: paidAt }
          : {}),
        ...(status === 'refunded' ? { refundedAt: new Date() } : {}),
      },
    });
    return id;
  }

  describe('RN10 - o acesso sai no fim dos 7 dias', () => {
    it('RN10 - a conta fica deleted, sem sessão, método de login, vínculo nem notificação', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      await db.notification.create({
        data: {
          userId: ana.userId,
          weddingId,
          type: 'rsvp',
          groupKey: `rsvp:${randomUUID()}`,
          payload: [],
        },
      });
      await db.notificationPreference.create({
        data: { userId: ana.userId, weddingId, type: 'rsvp', email: 'off' },
      });
      await db.authIdentity.create({
        data: { userId: ana.userId, provider: 'google', providerSubject: randomUUID() },
      });
      await ask(ana.cookie, ana.email).expect(200);

      // Antes do prazo, nada acontece.
      await job();
      expect((await user(ana.userId)).status).toBe('active');

      await due(ana.userId);
      await job();

      const after = await user(ana.userId);
      expect(after.status).toBe('deleted');
      expect(after.deletedAt).not.toBeNull();
      expect(await db.session.count({ where: { userId: ana.userId } })).toBe(0);
      expect(await db.authIdentity.count({ where: { userId: ana.userId } })).toBe(0);
      expect(await db.notification.count({ where: { userId: ana.userId } })).toBe(0);
      expect(await db.notificationPreference.count({ where: { userId: ana.userId } })).toBe(0);
      expect(await db.membership.count({ where: { userId: ana.userId, removedAt: null } })).toBe(0);
      // O vínculo fica como histórico, encerrado por ela mesma; o noivo perde o login.
      const left = await db.membership.findFirstOrThrow({ where: { userId: ana.userId } });
      expect(left.removedByUserId).toBe(ana.userId);
      expect(
        (await db.partner.findFirstOrThrow({ where: { weddingId, slot: 1 } })).userId,
      ).toBeNull();
      // O casamento com outro dono continua, e Marcos segue dono.
      expect((await wedding(weddingId)).status).toBe('published');
      expect(await db.membership.count({ where: { userId: marcos.userId, removedAt: null } })).toBe(
        1,
      );
      expect((await requestOf(ana.userId)).status).toBe('completed');
      expect(
        await db.applicationLog.count({
          where: { action: 'membership.left', entityId: left.id, weddingId },
        }),
      ).toBe(1);
      expect(
        await db.applicationLog.count({
          where: { action: 'user.access_removed', entityId: ana.userId },
        }),
      ).toBe(1);

      // Sem sessão, e o login do e-mail não entra mais (a conta é nova depois da lápide).
      expect((await me(ana.cookie)).status).toBe(401);
    });

    it('RN10 - a pendência da chave Pix que ela pediu cai e o outro dono é avisado', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      const key = await db.pixKey.create({
        data: {
          weddingId,
          keyType: 'email',
          kind: 'first',
          keyEncrypted: 'cifrado',
          keyHash: randomUUID(),
          keyMasked: 'ana***@gmail.com',
          holderName: 'Ana Beatriz Moreira',
          city: 'Campinas',
          status: 'pending_confirmation',
          confirmExpiresAt: new Date(Date.now() + DAY),
          requestedByUserId: ana.userId,
        },
      });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();

      const dropped = await db.pixKey.findUniqueOrThrow({ where: { id: key.id } });
      expect(dropped.status).toBe('canceled');
      expect(dropped.cancelReason).toBe('requester_removed');
      const notice = await db.pixKeyNotice.findFirst({
        where: { weddingId, recipientUserId: marcos.userId },
      });
      expect(notice).not.toBeNull();
      expect(
        await db.applicationLog.count({
          where: { action: 'pix_key.canceled', entityId: key.id, weddingId },
        }),
      ).toBe(1);
    });

    it('RN10 - a equipe do evento dela encerra e a que ela convidou como colaboradora cai', async () => {
      const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const dono = await signedInUser({ app, name: 'Bia Souza' });
      const { weddingId } = await seedWedding({
        db,
        ownerId: dono.userId,
        collaboratorIds: [planner.userId],
      });
      const other = await seedWedding({ db, ownerId: dono.userId });
      const plannerUser = await user(planner.userId);
      const staffEmail = `equipe.${randomUUID()}@kore.local`;
      // A equipe que ela convidou neste casamento (cai) e o acesso dela mesma em outro (encerra).
      const invited = await db.eventStaffAccess.create({
        data: {
          weddingId,
          email: staffEmail,
          grantedByUserId: planner.userId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + DAY),
        },
      });
      const own = await db.eventStaffAccess.create({
        data: {
          weddingId: other.weddingId,
          email: plannerUser.email!,
          userId: planner.userId,
          status: 'accepted',
          acceptedAt: new Date(),
          grantedByUserId: dono.userId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + DAY),
        },
      });
      const cookie = await openSession({ app, userId: planner.userId });
      await ask(cookie, plannerUser.email!).expect(200);
      await due(planner.userId);
      await job();

      expect(
        (await db.eventStaffAccess.findUniqueOrThrow({ where: { id: invited.id } })).revokedReason,
      ).toBe('collaborator_left');
      // O acesso dela mesma é apagado com a lápide; antes dela, estava encerrado por `account_deleted`.
      expect(await db.eventStaffAccess.findUnique({ where: { id: own.id } })).toBeNull();
      expect(
        await db.applicationLog.count({
          where: { action: 'event_staff.revoked', entityId: own.id },
        }),
      ).toBe(1);
      // O Referrer fica, inativo (RN10); o vínculo sai.
      const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: planner.userId } });
      expect(referrer.status).toBe('inactive');
      expect(referrer.deactivatedAt).not.toBeNull();
    });
  });

  describe('RN11 - a lápide', () => {
    it('RN11 - sem trava, o e-mail fica livre e nome, e-mail e avatar viram nulos', async () => {
      const { ana } = await soleOwnerWedding();
      await db.user.update({
        where: { id: ana.userId },
        data: {
          avatarKey: 'avatars/ana.png',
          emailIssue: 'bounce',
          emailIssueAt: new Date(),
          lastEmailLoginAt: new Date(),
        },
      });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();

      const after = await user(ana.userId);
      // A marca e a prova do e-mail saem com ele (decisão 509(6)).
      expect(after).toMatchObject({ emailIssue: null, emailIssueAt: null, lastEmailLoginAt: null });
      expect(after).toMatchObject({ status: 'deleted', email: null, name: null, avatarKey: null });
      expect((await requestOf(ana.userId)).status).toBe('completed');
      expect((await requestOf(ana.userId)).completedAt).not.toBeNull();

      // O e-mail está livre: o login cria uma conta nova, sem herdar nada.
      const clientIp = ip();
      await http()
        .post('/v1/auth/login-challenges')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', clientIp)
        .send({ email: ana.email })
        .expect(202);
      await waitForInbox({ to: ana.email, subject: SUBJECT.login });
      const { token } = await latestLoginEmailOf({ to: ana.email });
      await http()
        .post('/v1/auth/login-challenges/verify')
        .set('X-Forwarded-For', clientIp)
        .send({ token })
        .expect(200);
      const fresh = await db.user.findUniqueOrThrow({ where: { email: ana.email } });
      expect(fresh.id).not.toBe(ana.userId);
      expect(await db.membership.count({ where: { userId: fresh.id } })).toBe(0);
    });

    it('RN11 - antes da lápide o e-mail fica reservado e o login da conta deleted é recusado', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await seedPayment({ weddingId, ownerId: ana.userId, status: 'refund_requested' });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await user(ana.userId)).email).toBe(ana.email.toLowerCase());

      const clientIp = ip();
      await http()
        .post('/v1/auth/login-challenges')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', clientIp)
        .send({ email: ana.email })
        .expect(202);
      await waitForInbox({ to: ana.email, subject: SUBJECT.login });
      const { token } = await latestLoginEmailOf({ to: ana.email });
      const response = await http()
        .post('/v1/auth/login-challenges/verify')
        .set('X-Forwarded-For', clientIp)
        .send({ token })
        .expect(403);
      expect(response.body.error).toBe('USER_BLOCKED');
      expect(response.headers['set-cookie']).toBeUndefined();
    });
  });

  describe('RN11 - varredura depois da lápide', () => {
    /**
     * O que a lei manda guardar e fica com o nome ou o e-mail (decisão 474 A15). Cada linha é
     * `tabela.coluna`; fora daqui, nenhuma coluna de texto ou jsonb guarda a pessoa.
     */
    const KEPT = [
      // O nome de quem assina o pagamento fica com o recibo (prova fiscal e do estorno).
      'payments.payer_name',
    ];

    it('RN11 - o perfil criado pela rota deixa a assessoria: o vínculo encerra e o nome sai, salvo havendo outro membro', async () => {
      const creditName = `Assessoria ${randomUUID().slice(0, 8).replace(/\d/g, 'x')} Quintanilha`;
      const signup = async (name: string) => {
        const person = await signedInUser({ app });
        await send('post', '/v1/me/planner', person.cookie, {
          creditName: name,
          phone: '(19) 3333-4444',
          whatsapp: '(19) 99999-8888',
          cities: ['Campinas (SP)'],
          termsVersion: process.env.TERMS_VERSION,
        }).expect(201);
        return person;
      };
      const alone = await signup(creditName);
      const shared = await signup(`${creditName} Dois`);
      const orgOf = (userId: string) =>
        db.organization.findFirstOrThrow({
          where: { members: { some: { userId, role: 'owner' } } },
          include: { members: true },
        });
      const sharedOrg = await orgOf(shared.userId);
      await db.organizationMember.create({
        data: {
          organizationId: sharedOrg.id,
          userId: (await signedInUser({ app })).userId,
          role: 'member',
        },
      });
      for (const person of [alone, shared]) {
        await ask(person.cookie, person.email).expect(200);
        await due(person.userId);
      }
      await job();

      const aloneOrg = await orgOf(alone.userId);
      expect(aloneOrg.name).toBe('[excluído]');
      expect(aloneOrg.members.every((member) => member.removedAt !== null)).toBe(true);
      // Com outro membro ativo o nome fica (caso levado ao orquestrador); o vínculo dela encerra.
      const keptOrg = await orgOf(shared.userId);
      expect(keptOrg.name).toBe(`${creditName} Dois`);
      expect(
        keptOrg.members.find((member) => member.userId === shared.userId)?.removedAt,
      ).not.toBeNull();
      expect(
        (await owner.query(`SELECT 1 FROM organizations WHERE name = $1`, [creditName])).rowCount,
      ).toBe(0);
    });

    it('RN11 - nenhuma coluna de texto nem jsonb guarda o e-mail ou o nome da pessoa', async () => {
      const unique = `Zeferina ${randomUUID().slice(0, 8)} Quintanilha`;
      const ana = await signedInUser({ app, name: unique });
      const marcos = await signedInUser({ app, name: 'Marcos Lima' });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      await db.membership.create({ data: { weddingId, userId: marcos.userId, role: 'owner' } });
      await db.partner.updateMany({
        where: { weddingId, slot: 2 },
        data: { userId: marcos.userId },
      });
      await db.wedding.update({
        where: { id: weddingId },
        data: { status: 'published', contactEmail: ana.email },
      });
      // Rastros que carregam o e-mail dela: log, alerta, convite, troca de e-mail e login.
      await db.applicationLog.create({
        data: {
          action: 'access_invitation.sent',
          actorKind: 'user',
          actorUserId: ana.userId,
          weddingId,
          data: { email: ana.email, nested: { to: ana.email.toUpperCase() } },
        },
      });
      await db.alert.create({
        data: {
          type: 'purge_failed',
          entityType: 'user',
          entityId: ana.userId,
          data: { email: ana.email },
        },
      });
      await db.loginChallenge.create({
        data: {
          email: ana.email,
          codeHash: 'x',
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + HOUR),
        },
      });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');

      const columns = (
        await owner.query<{ table_name: string; column_name: string; data_type: string }>(
          `SELECT table_name, column_name, data_type FROM information_schema.columns
           WHERE table_schema = 'public'
             AND data_type IN ('text', 'character varying', 'jsonb', 'json', 'citext', 'ARRAY')
             AND table_name IN (SELECT table_name FROM information_schema.tables
                                WHERE table_schema = 'public' AND table_type = 'BASE TABLE')`,
        )
      ).rows.filter((column) => !KEPT.includes(`${column.table_name}.${column.column_name}`));
      const needles = [ana.email.toLowerCase(), unique.toLowerCase()];
      const found: string[] = [];
      for (const { table_name, column_name } of columns)
        for (const needle of needles) {
          const { rowCount } = await owner.query(
            `SELECT 1 FROM "${table_name}" WHERE lower("${column_name}"::text) LIKE $1 LIMIT 1`,
            [`%${needle}%`],
          );
          if (rowCount) found.push(`${table_name}.${column_name} ~ ${needle}`);
        }
      // O nome fica onde o casamento o mostra a quem ficou: o Partner (decisão 474 A15).
      expect(found.filter((hit) => !hit.startsWith('partners.display_name'))).toEqual([]);
    });
  });

  describe('Agradecimento RN13 - o texto do casal sai com o casamento na exclusão da conta', () => {
    it('Agradecimento RN13 - único dono: a lápide zera o texto depois da festa', async () => {
      const ana = await signedInUser({ app });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      await db.wedding.update({
        where: { id: weddingId },
        data: { thankYouMessage: `Com carinho, ${ana.email}` },
      });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);

      await job();

      const purged = await wedding(weddingId);
      expect(purged.status).toBe('purged');
      expect(purged.thankYouMessage).toBeNull();
    });
  });

  describe('RN11 - a lápide só apaga o que foi da pessoa excluída', () => {
    /** O que um endereço deixa nas tabelas: convite pendente, acesso de equipe e uma linha de log. */
    async function seedTraces({
      email,
      ownerId,
      weddingId,
    }: {
      email: string;
      ownerId: string;
      weddingId: string;
    }) {
      const invitation = await db.accessInvitation.create({
        data: {
          weddingId,
          kind: 'planner',
          role: 'collaborator',
          email,
          tokenHash: randomUUID(),
          invitedByUserId: ownerId,
          expiresAt: new Date(Date.now() + DAY),
        },
      });
      const staff = await db.eventStaffAccess.create({
        data: {
          weddingId,
          email,
          grantedByUserId: ownerId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + DAY),
        },
      });
      const log = await db.applicationLog.create({
        data: {
          action: 'access_invitation.sent',
          actorKind: 'user',
          actorUserId: ownerId,
          weddingId,
          data: { email },
        },
      });
      return async () => {
        expect(
          await db.accessInvitation.findUnique({ where: { id: invitation.id } }),
        ).not.toBeNull();
        expect(await db.eventStaffAccess.findUnique({ where: { id: staff.id } })).not.toBeNull();
        expect((await db.applicationLog.findUniqueOrThrow({ where: { id: log.id } })).data).toEqual(
          {
            email,
          },
        );
      };
    }

    it('RN11 - o e-mail que ela só pediu na troca não leva dado de quem é dono dele', async () => {
      const carla = await signedInUser({ app, name: 'Carla Menezes' });
      const carlaWedding = await seedWedding({ db, ownerId: carla.userId });
      await db.wedding.update({
        where: { id: carlaWedding.weddingId },
        data: { contactEmail: carla.email },
      });
      const intact = await seedTraces({
        email: carla.email,
        ownerId: carla.userId,
        weddingId: carlaWedding.weddingId,
      });

      // Ana pede a troca para o e-mail da Carla: a API responde 202 a qualquer endereço.
      const { ana } = await soleOwnerWedding();
      await send('post', '/v1/me/email-change', ana.cookie, { email: carla.email }).expect(202);
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');

      expect((await wedding(carlaWedding.weddingId)).contactEmail).toBe(carla.email.toLowerCase());
      await intact();
    });

    it('RN11 - o endereço que ela só pediu, sem conta de ninguém, também não leva nada', async () => {
      const bia = await signedInUser({ app, name: 'Bia Souza' });
      const biaWedding = await seedWedding({ db, ownerId: bia.userId });
      const stranger = `quem.${randomUUID()}@kore.local`;
      await db.wedding.update({
        where: { id: biaWedding.weddingId },
        data: { contactEmail: stranger },
      });
      const intact = await seedTraces({
        email: stranger,
        ownerId: bia.userId,
        weddingId: biaWedding.weddingId,
      });

      const { ana } = await soleOwnerWedding();
      await send('post', '/v1/me/email-change', ana.cookie, { email: stranger }).expect(202);
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');

      // O pedido de troca some com ela, mas o endereço nunca foi provado dela.
      expect(await db.emailChangeRequest.count({ where: { userId: ana.userId } })).toBe(0);
      expect((await wedding(biaWedding.weddingId)).contactEmail).toBe(stranger);
      await intact();
    });

    it('RN11 - o endereço velho que hoje é o e-mail de outra conta fica com ela', async () => {
      const bruno = await signedInUser({ app, name: 'Bruno Tavares' });
      const { ana } = await soleOwnerWedding();
      // A troca confirmada de Ana deixou o endereço antigo livre; Bruno ficou com ele.
      await owner.query(
        `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash, changed_at,
                                    cancel_expires_at)
         VALUES ($1, $2, $3, $4, $5, now() - interval '2 days', now() - interval '1 day')`,
        [uuidV7(), ana.userId, bruno.email, ana.email, randomUUID()],
      );
      const brunoWedding = await seedWedding({ db, ownerId: bruno.userId });
      await db.wedding.update({
        where: { id: brunoWedding.weddingId },
        data: { contactEmail: bruno.email },
      });
      const intact = await seedTraces({
        email: bruno.email,
        ownerId: bruno.userId,
        weddingId: brunoWedding.weddingId,
      });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await wedding(brunoWedding.weddingId)).contactEmail).toBe(bruno.email.toLowerCase());
      await intact();
    });

    it('RN11 - o log que cita só o endereço inteiro dela é reescrito; o que o contém, não', async () => {
      const ana = await signedInUser({ app });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      await db.wedding.update({ where: { id: weddingId }, data: { status: 'published' } });
      const create = (data: object) =>
        db.applicationLog.create({
          data: { action: 'access_invitation.sent', actorKind: 'system', weddingId, data },
        });
      const whole = await create({ email: ana.email, text: `fale com ${ana.email}.` });
      const inside = await create({ joana: `jo${ana.email}`, other: `${ana.email}.br` });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      const dataOf = async (id: string) =>
        (await db.applicationLog.findUniqueOrThrow({ where: { id } })).data;
      expect(await dataOf(whole.id)).toEqual({
        email: '[excluído]',
        text: 'fale com [excluído].',
      });
      expect(await dataOf(inside.id)).toEqual({
        joana: `jo${ana.email}`,
        other: `${ana.email}.br`,
      });
    });
  });

  describe('484(14) - o contato do casamento e o nome da assessoria', () => {
    it('RN12 - o contato passa ao e-mail de login do outro dono, que é avisado; sem dono, fica nulo e o Admin é avisado', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      // Dinheiro pendente: um reembolso pedido (segura também a lápide do último a sair).
      await seedPayment({ weddingId, ownerId: ana.userId, status: 'refund_requested' });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await wedding(weddingId)).contactEmail).toBe(marcos.email.toLowerCase());
      await waitForInbox({
        to: marcos.email,
        subject: 'Seu e-mail agora é o contato do casamento',
      });
      expect(
        await db.applicationLog.count({
          where: { action: 'wedding.contact_repointed', weddingId },
        }),
      ).toBe(1);
      expect(await db.alert.count({ where: { weddingId, type: 'wedding_contact_missing' } })).toBe(
        0,
      );

      // Marcos também sai: não sobra dono, o contato fica nulo e o casamento espera o expurgo.
      await ask(marcos.cookie, marcos.email).expect(200);
      await due(marcos.userId);
      await job();
      const waiting = await wedding(weddingId);
      expect(waiting.status).toBe('published');
      expect(waiting.contactEmail).toBeNull();
      expect(await requestOf(marcos.userId)).toMatchObject({ status: 'waiting_lock' });
      expect(
        await db.alert.count({
          where: { weddingId, type: 'wedding_contact_missing', status: 'open' },
        }),
      ).toBe(1);
      expect(
        await db.applicationLog.count({ where: { action: 'wedding.contact_cleared', weddingId } }),
      ).toBe(1);
    });

    it('RN12 - pagamento contestado também conta como dinheiro pendente no Alert do contato nulo', async () => {
      const ana = await signedInUser({ app });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      await db.wedding.update({
        where: { id: weddingId },
        data: { status: 'published', contactEmail: ana.email },
      });
      await seedPayment({ weddingId, ownerId: ana.userId, status: 'disputed' });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await wedding(weddingId)).contactEmail).toBeNull();
      expect(
        await db.alert.count({
          where: { weddingId, type: 'wedding_contact_missing', status: 'open' },
        }),
      ).toBe(1);
    });

    it('RN12 - sem dinheiro pendente, o contato nulo não abre Alert', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await db.wedding.update({ where: { id: weddingId }, data: { contactEmail: ana.email } });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect(await db.alert.count({ where: { weddingId, type: 'wedding_contact_missing' } })).toBe(
        0,
      );
    });

    describe('496(2) - o contato nunca fica nulo havendo dono, seja quem for que sai', () => {
      const MOVED = 'Seu e-mail agora é o contato do casamento';
      const FROM_COUPLE = 'A outra pessoa do casal excluiu a conta.';
      const FROM_OTHER =
        'O e-mail de contato do site era de uma pessoa que excluiu a conta no Kore.';

      /** Ana, dona, com Carla de colaboradora; o contato do site é o endereço dado. */
      async function withCollaborator({ contact }: { contact?: string } = {}) {
        const ana = await signedInUser({ app });
        const carla = await signedInUser({ app, name: 'Carla Menezes' });
        const { weddingId } = await seedWedding({
          db,
          ownerId: ana.userId,
          collaboratorIds: [carla.userId],
        });
        await setContact(weddingId, contact ?? carla.email);
        return { ana, carla, weddingId };
      }
      const setContact = (weddingId: string, contactEmail: string) =>
        db.wedding.update({
          where: { id: weddingId },
          data: { status: 'published', contactEmail },
        });
      const leave = async (person: { cookie: string; email: string; userId: string }) => {
        await ask(person.cookie, person.email).expect(200);
        await due(person.userId);
        await job();
      };
      /** A troca confirmada há 30 dias: `old` foi o endereço da pessoa. */
      const changedFrom = ({
        userId,
        email,
        old,
      }: {
        userId: string;
        email: string;
        old: string;
      }) =>
        owner.query(
          `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
                                      changed_at, cancel_expires_at)
           VALUES ($1, $2, $3, $4, $5, now() - interval '30 days', now() - interval '23 days')`,
          [uuidV7(), userId, old, email, randomUUID()],
        );
      const logs = (weddingId: string, action: string) =>
        db.applicationLog.findMany({ where: { weddingId, action } });

      /** O contato passou a `to`, com um log, um e-mail (com a frase dada) e nenhum Alert. */
      async function expectMoved({
        weddingId,
        to,
        phrase,
      }: {
        weddingId: string;
        to: { userId: string; email: string };
        phrase: string;
      }) {
        expect((await wedding(weddingId)).contactEmail).toBe(to.email.toLowerCase());
        const moved = await logs(weddingId, 'wedding.contact_repointed');
        expect(moved.map((log) => log.data)).toEqual([{ toUserId: to.userId }]);
        expect(await logs(weddingId, 'wedding.contact_cleared')).toEqual([]);
        expect(await db.alert.count({ where: { weddingId } })).toBe(0);
        await waitForInbox({ to: to.email, subject: MOVED });
        const mails = await inbox({ to: to.email, subject: MOVED });
        expect(mails).toHaveLength(1);
        expect(await messageText({ id: mails[0].ID })).toContain(phrase);
      }

      it('RN12 (496(2)) - o contato era da colaboradora: passa ao login da dona, com o texto de quem não é do casal', async () => {
        const { ana, carla, weddingId } = await withCollaborator();
        await leave(carla);
        expect((await requestOf(carla.userId)).status).toBe('completed');
        await expectMoved({ weddingId, to: ana, phrase: FROM_OTHER });
      });

      it('RN12 (496(2)) - o contato era da cerimonialista: passa ao login da dona', async () => {
        const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
        const email = (await user(planner.userId)).email!;
        const ana = await signedInUser({ app });
        const { weddingId } = await seedWedding({
          db,
          ownerId: ana.userId,
          collaboratorIds: [planner.userId],
        });
        await setContact(weddingId, email);
        const cookie = await openSession({ app, userId: planner.userId });
        await leave({ cookie, email, userId: planner.userId });
        await expectMoved({ weddingId, to: ana, phrase: FROM_OTHER });
      });

      it('RN12 (496(2)) - o contato era um endereço antigo da dona que saiu: passa ao outro dono', async () => {
        const { ana, marcos, weddingId } = await twoOwners();
        const old = `antigo.${randomUUID()}@kore.local`;
        await changedFrom({ ...ana, old });
        await setContact(weddingId, old);
        await leave(ana);
        await expectMoved({ weddingId, to: marcos, phrase: FROM_COUPLE });
      });

      it('RN12 (496(2)) - o contato era um endereço antigo da colaboradora: passa à dona', async () => {
        const old = `antigo.${randomUUID()}@kore.local`;
        const { ana, carla, weddingId } = await withCollaborator({ contact: old });
        await changedFrom({ ...carla, old });
        await leave(carla);
        await expectMoved({ weddingId, to: ana, phrase: FROM_OTHER });
      });

      it('RN12 (496(2)) - com dois donos, passa a quem entrou primeiro', async () => {
        const { ana, carla, weddingId } = await withCollaborator();
        const marcos = await signedInUser({ app, name: 'Marcos Lima' });
        await db.membership.create({
          data: {
            weddingId,
            userId: marcos.userId,
            role: 'owner',
            createdAt: new Date(Date.now() - 30 * DAY),
          },
        });
        await leave(carla);
        await expectMoved({ weddingId, to: marcos, phrase: FROM_OTHER });
        expect(await inbox({ to: ana.email, subject: MOVED })).toEqual([]);
      });

      it('RN12 (496(2)) - quem já tinha saído do casamento também deixa o contato ao dono', async () => {
        const { ana, carla, weddingId } = await withCollaborator();
        await db.membership.updateMany({
          where: { weddingId, userId: carla.userId },
          data: { removedAt: new Date(Date.now() - DAY), removedByUserId: carla.userId },
        });
        await leave(carla);
        await expectMoved({ weddingId, to: ana, phrase: FROM_OTHER });
        expect(await logs(weddingId, 'membership.left')).toEqual([]);
      });

      it('RN12 (496(2)) - o endereço que voltou ao contato enquanto a lápide espera também passa ao dono', async () => {
        const { ana, marcos, weddingId } = await twoOwners();
        await setContact(weddingId, marcos.email);
        // Outro casamento, só da Ana, com reembolso em andamento: segura a lápide.
        const own = await seedWedding({ db, ownerId: ana.userId });
        const paymentId = await seedPayment({
          weddingId: own.weddingId,
          ownerId: ana.userId,
          status: 'refund_requested',
        });
        await leave(ana);
        expect((await requestOf(ana.userId)).status).toBe('waiting_lock');
        await setContact(weddingId, ana.email);
        await db.payment.update({
          where: { id: paymentId },
          data: { status: 'refunded', refundedAt: new Date() },
        });
        await job();
        expect((await requestOf(ana.userId)).status).toBe('completed');
        await expectMoved({ weddingId, to: marcos, phrase: FROM_COUPLE });
      });

      it('RN12 e 484(14) - sem dono, o endereço antigo fica nulo e o dinheiro pendente abre o Alert', async () => {
        const { ana, weddingId } = await soleOwnerWedding();
        const old = `antigo.${randomUUID()}@kore.local`;
        await changedFrom({ ...ana, old });
        await setContact(weddingId, old);
        await seedPayment({ weddingId, ownerId: ana.userId, status: 'refund_requested' });
        await leave(ana);
        expect((await wedding(weddingId)).contactEmail).toBeNull();
        expect(await logs(weddingId, 'wedding.contact_cleared')).toHaveLength(1);
        expect(
          await db.alert.count({
            where: { weddingId, type: 'wedding_contact_missing', status: 'open' },
          }),
        ).toBe(1);
      });

      it('RN12 (496(2)) - o endereço antigo que hoje é o login de um dono ativo não muda nem avisa', async () => {
        const { ana, marcos, weddingId } = await twoOwners();
        await changedFrom({ ...ana, old: marcos.email });
        await setContact(weddingId, marcos.email);
        await leave(ana);
        expect((await wedding(weddingId)).contactEmail).toBe(marcos.email.toLowerCase());
        expect(await logs(weddingId, 'wedding.contact_repointed')).toEqual([]);
        expect(await inbox({ to: marcos.email, subject: MOVED })).toEqual([]);
      });

      it('RN11 e RN12 - o contato que não é dela, ou que hoje é o login de outra conta, fica', async () => {
        const bia = await signedInUser({ app, name: 'Bia Souza' });
        const { carla, weddingId } = await withCollaborator({ contact: bia.email });
        await changedFrom({ ...carla, old: bia.email });
        const other = await seedWedding({
          db,
          ownerId: bia.userId,
          collaboratorIds: [carla.userId],
        });
        const contact = `site.${randomUUID()}@kore.local`;
        await setContact(other.weddingId, contact);
        await leave(carla);
        expect((await wedding(weddingId)).contactEmail).toBe(bia.email.toLowerCase());
        expect((await wedding(other.weddingId)).contactEmail).toBe(contact);
        expect(await inbox({ to: bia.email, subject: MOVED })).toEqual([]);
      });
    });

    it('RN12 - o site e o RSVP com contactEmail nulo respondem, sem o e-mail de contato', async () => {
      const ana = await signedInUser({ app, name: 'Ana' });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      const slug = `ana-e-marcos-${randomUUID().slice(0, 8)}`;
      await db.wedding.update({
        where: { id: weddingId },
        data: {
          slug,
          status: 'published',
          publishedAt: new Date(Date.now() - 10 * DAY),
          eventDate: new Date(Date.now() + 60 * DAY),
          endDate: new Date(Date.now() + 90 * DAY),
          publicationSource: 'courtesy',
          contactWhatsapp: '+5519998764521',
          contactEmail: null,
        },
      });
      const created = await send('post', `/v1/weddings/${weddingId}/parties`, ana.cookie, {
        name: 'Família Moreira',
        guests: [{ name: 'Célia Moreira', ageGroup: 'adult' }],
      }).expect(201);
      const party = await db.party.findUniqueOrThrow({ where: { id: created.body.id } });
      const session = await http()
        .post(`/v1/sites/${slug}/party-session`)
        .set('Origin', 'http://localhost:5174')
        .set('X-Forwarded-For', ip())
        .send({ token: party.linkToken })
        .expect(200);
      const cookie = ([] as string[]).concat(session.headers['set-cookie'])[0].split(';')[0];
      const site = await http()
        .get(`/v1/sites/${slug}`)
        .set('Origin', 'http://localhost:5174')
        .set('Cookie', cookie)
        .expect(200);
      expect(site.body.contact).toEqual({ whatsapp: '+5519998764521', email: null });
      const rsvp = await http()
        .get(`/v1/sites/${slug}/rsvp`)
        .set('Origin', 'http://localhost:5174')
        .set('Cookie', cookie)
        .expect(200);
      expect(rsvp.body.contact).toEqual({ whatsapp: '+5519998764521', email: null });
    });

    it('RN11 - o nome da assessoria sai com a lápide e o Referrer só volta a ativo com nome', async () => {
      const unique = `Assessoria ${randomUUID().slice(0, 8)} Prado`;
      const planner = await seedReferrer({ db, kind: 'planner', name: unique });
      await owner.query(
        `UPDATE planners SET credit_name = $2 WHERE referrer_id = (
        SELECT id FROM referrers WHERE user_id = $1)`,
        [planner.userId, unique],
      );
      const cookie = await openSession({ app, userId: planner.userId });
      const email = (await user(planner.userId)).email!;
      const before = await db.referrer.findUniqueOrThrow({ where: { userId: planner.userId } });
      const nameLog = await db.applicationLog.create({
        data: {
          action: 'planner.credit_name_changed',
          actorKind: 'user',
          actorUserId: planner.userId,
          entityType: 'referrer',
          entityId: before.id,
          data: { from: 'Antiga Assessoria', to: unique },
        },
      });
      // Outra cerimonialista, com o log da troca dela: a lápide da primeira não o toca.
      const bystander = await seedReferrer({ db, kind: 'planner', name: 'Marta Dias' });
      const bystanderReferrer = await db.referrer.findUniqueOrThrow({
        where: { userId: bystander.userId },
      });
      const bystanderLog = await db.applicationLog.create({
        data: {
          action: 'planner.credit_name_changed',
          actorKind: 'user',
          actorUserId: bystander.userId,
          entityType: 'referrer',
          entityId: bystanderReferrer.id,
          data: { from: 'Dias Antiga', to: 'Dias Eventos' },
        },
      });
      await ask(cookie, email).expect(200);
      await due(planner.userId);
      await job();
      const referrer = await db.referrer.findUniqueOrThrow({
        where: { userId: planner.userId },
        include: { planner: true },
      });
      expect(referrer.status).toBe('inactive');
      expect(referrer.planner?.creditName).toBeNull();
      // O nome também sai do log da troca (484(14)); o log fica.
      expect(
        (await db.applicationLog.findUniqueOrThrow({ where: { id: nameLog.id } })).data,
      ).toEqual({ from: '[excluído]', to: '[excluído]' });
      expect(
        (await db.applicationLog.findUniqueOrThrow({ where: { id: bystanderLog.id } })).data,
      ).toEqual({ from: 'Dias Antiga', to: 'Dias Eventos' });
      // O nome nulo só existe com o Referrer inativo (CHECK por gatilho).
      await expect(
        owner.query(`UPDATE referrers SET status = 'active' WHERE id = $1`, [referrer.id]),
      ).rejects.toThrow(/não volta a ativo/);
      const other = await seedReferrer({ db, kind: 'planner', name: 'Marta Dias' });
      const otherReferrer = await db.referrer.findUniqueOrThrow({
        where: { userId: other.userId },
      });
      await expect(
        owner.query(`UPDATE planners SET credit_name = NULL WHERE referrer_id = $1`, [
          otherReferrer.id,
        ]),
      ).rejects.toThrow(/nulo só com o Referrer inativo/);
    });
  });

  describe('revisão do Crivo no #316', () => {
    it('RN11 - o endereço velho que passou por outra conta não leva os dados dela', async () => {
      const bia = await signedInUser({ app, name: 'Bia Souza' });
      const biaWedding = await seedWedding({ db, ownerId: bia.userId });
      const ursula = await signedInUser({ app, name: 'Úrsula Prado' });
      const shared = `contato.${randomUUID()}@assessoria.local`;
      // O endereço foi da Ana, depois da Úrsula, que o trocou: hoje não é de ninguém.
      const { ana } = await soleOwnerWedding();
      for (const [userId, to] of [
        [ana.userId, ana.email],
        [ursula.userId, ursula.email],
      ])
        await owner.query(
          `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
                                      changed_at, cancel_expires_at)
           VALUES ($1, $2, $3, $4, $5, now() - interval '30 days', now() - interval '29 days')`,
          [uuidV7(), userId, shared, to, randomUUID()],
        );
      const staff = await db.eventStaffAccess.create({
        data: {
          weddingId: biaWedding.weddingId,
          email: shared,
          userId: ursula.userId,
          status: 'accepted',
          acceptedAt: new Date(),
          grantedByUserId: bia.userId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + DAY),
        },
      });
      const invitation = await db.accessInvitation.create({
        data: {
          weddingId: biaWedding.weddingId,
          kind: 'planner',
          role: 'collaborator',
          email: shared,
          acceptedAt: new Date(),
          acceptedByUserId: ursula.userId,
          tokenHash: randomUUID(),
          invitedByUserId: bia.userId,
          expiresAt: new Date(Date.now() + DAY),
        },
      });
      const log = await db.applicationLog.create({
        data: {
          action: 'access_invitation.sent',
          actorKind: 'user',
          actorUserId: bia.userId,
          weddingId: biaWedding.weddingId,
          data: { email: shared },
        },
      });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');

      expect(await db.eventStaffAccess.findUnique({ where: { id: staff.id } })).not.toBeNull();
      expect(await db.accessInvitation.findUnique({ where: { id: invitation.id } })).toMatchObject({
        email: shared,
      });
      expect((await db.applicationLog.findUniqueOrThrow({ where: { id: log.id } })).data).toEqual({
        email: shared,
      });
    });

    it('501(6) - o convite que ela aceitou perde o endereço, seja qual for; o aceito por outra conta fica', async () => {
      const { ana } = await twoOwners();
      const bia = await signedInUser({ app });
      const { weddingId } = await seedWedding({ db, ownerId: bia.userId });
      const carla = await signedInUser({ app });
      const sentTo = (name: string) => `${name}.${randomUUID()}@gmail.com`;
      const accepted = (data: {
        kind: 'couple' | 'planner';
        email: string;
        acceptedByUserId: string;
        acceptedForEmail: string;
      }) =>
        db.accessInvitation.create({
          data: {
            ...data,
            weddingId,
            role: data.kind === 'couple' ? 'owner' : 'collaborator',
            acceptedAt: new Date(),
            tokenHash: randomUUID(),
            invitedByUserId: bia.userId,
            expiresAt: new Date(Date.now() + DAY),
          },
        });
      const hers = { acceptedByUserId: ana.userId, acceptedForEmail: ana.email };
      const planner = await accepted({ kind: 'planner', email: sentTo('ana.trabalho'), ...hers });
      const couple = await accepted({ kind: 'couple', email: sentTo('ana.outra'), ...hers });
      // Mandado ao login de outra conta e aceito por ela: o endereço também sai deste convite.
      const toCarla = await accepted({ kind: 'planner', email: carla.email, ...hers });
      const others = await accepted({
        kind: 'planner',
        email: sentTo('carla.trabalho'),
        acceptedByUserId: carla.userId,
        acceptedForEmail: carla.email,
      });

      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');

      const find = (id: string) => db.accessInvitation.findUnique({ where: { id } });
      expect(await find(planner.id)).toBeNull();
      expect(await find(toCarla.id)).toBeNull();
      expect(await find(couple.id)).toMatchObject({ email: null, acceptedForEmail: null });
      expect(await find(others.id)).toEqual(others);
    });

    it('RN12 - o outro dono com a conta bloqueada ainda é dono: o casamento fica e o contato passa a ele', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      await ask(ana.cookie, ana.email).expect(200);
      await db.user.update({ where: { id: marcos.userId }, data: { status: 'blocked' } });
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');
      const kept = await wedding(weddingId);
      expect(kept.status).not.toBe('purged');
      expect(kept.accountDeletionRequestId).toBeNull();
      expect(kept.contactEmail).toBe(marcos.email);
    });

    it('RN11 - só a defesa por linha protege a outra conta que usou o endereço sem troca registrada', async () => {
      const bia = await signedInUser({ app, name: 'Bia Souza' });
      const biaWedding = await seedWedding({ db, ownerId: bia.userId });
      const ursula = await signedInUser({ app, name: 'Úrsula Prado' });
      const shared = `contato.${randomUUID()}@assessoria.local`;
      const { ana } = await soleOwnerWedding();
      // Só a Ana tem troca registrada; a Úrsula ficou com o endereço pelo suporte, sem email_changes.
      await owner.query(
        `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
                                    changed_at, cancel_expires_at)
         VALUES ($1, $2, $3, $4, $5, now() - interval '30 days', now() - interval '29 days')`,
        [uuidV7(), ana.userId, shared, ana.email, randomUUID()],
      );
      const staff = await db.eventStaffAccess.create({
        data: {
          weddingId: biaWedding.weddingId,
          email: shared,
          userId: ursula.userId,
          status: 'accepted',
          acceptedAt: new Date(),
          grantedByUserId: bia.userId,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + DAY),
        },
      });
      const invite = (data: object) =>
        db.accessInvitation.create({
          data: {
            weddingId: biaWedding.weddingId,
            kind: 'planner',
            role: 'collaborator',
            acceptedAt: new Date(),
            acceptedByUserId: ursula.userId,
            tokenHash: randomUUID(),
            invitedByUserId: bia.userId,
            expiresAt: new Date(Date.now() + DAY),
            ...data,
          },
        });
      const byAddress = await invite({ email: shared });
      const forAddress = await invite({ email: ursula.email, acceptedForEmail: shared });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');

      expect(await db.eventStaffAccess.findUnique({ where: { id: staff.id } })).not.toBeNull();
      expect(await db.accessInvitation.findUnique({ where: { id: byAddress.id } })).not.toBeNull();
      expect(
        await db.accessInvitation.findUniqueOrThrow({ where: { id: forAddress.id } }),
      ).toMatchObject({ acceptedForEmail: shared });
    });

    it('RN13 - o outro dono sai nos 7 dias: o casamento em que ela ficou como última dona sai junto', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      await ask(ana.cookie, ana.email).expect(200);
      // Ana não é a única dona hoje: o casamento não foi marcado.
      expect((await wedding(weddingId)).accountDeletionRequestId).toBeNull();
      const membership = await db.membership.findFirstOrThrow({
        where: { weddingId, userId: marcos.userId },
      });
      await http()
        .delete(`/v1/weddings/${weddingId}/memberships/${membership.id}`)
        .set('Cookie', marcos.cookie)
        .set('Origin', ORIGIN)
        .expect(204);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('completed');
      const purged = await wedding(weddingId);
      expect(purged.status).toBe('purged');
      expect(purged.contactEmail).toBeNull();
    });

    it('RN13 - o mesmo, com uma trava de dinheiro: o casamento espera marcado, sem dono, e o expurgo não o toca', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      const paymentId = await seedPayment({
        weddingId,
        ownerId: ana.userId,
        status: 'refund_requested',
      });
      await ask(ana.cookie, ana.email).expect(200);
      const membership = await db.membership.findFirstOrThrow({
        where: { weddingId, userId: marcos.userId },
      });
      await http()
        .delete(`/v1/weddings/${weddingId}/memberships/${membership.id}`)
        .set('Cookie', marcos.cookie)
        .set('Origin', ORIGIN)
        .expect(204);
      await due(ana.userId);
      await job();
      const request = await requestOf(ana.userId);
      expect(request).toMatchObject({ status: 'waiting_lock', holdKind: 'refund_in_progress' });
      expect((await wedding(weddingId)).accountDeletionRequestId).toBe(request.id);
      await worker.get(PurgeOwnerlessWeddings).execute({ now: new Date(Date.now() + 400 * DAY) });
      expect((await wedding(weddingId)).status).toBe('published');
      await db.payment.update({
        where: { id: paymentId },
        data: { status: 'refunded', refundedAt: new Date() },
      });
      await job();
      expect((await wedding(weddingId)).status).toBe('purged');
    });

    it('RN10, RN11 - quatro jobs ao mesmo tempo: cada conta sai uma vez só, em várias rodadas', async () => {
      for (let round = 0; round < 4; round++) {
        const people = await Promise.all([1, 2, 3].map(() => soleOwnerWedding()));
        for (const { ana } of people) {
          await ask(ana.cookie, ana.email).expect(200);
          await due(ana.userId);
        }
        await Promise.all([job(), job(), job(), job()]);
        for (const { ana, weddingId } of people) {
          expect((await requestOf(ana.userId)).status).toBe('completed');
          const count = (where: object) => db.applicationLog.count({ where });
          expect(await count({ action: 'user.access_removed', entityId: ana.userId })).toBe(1);
          expect(await count({ action: 'user.deleted', entityId: ana.userId })).toBe(1);
          expect(await count({ action: 'wedding.purged', entityId: weddingId })).toBe(1);
          expect(await count({ action: 'membership.left', weddingId })).toBe(1);
        }
        for (const { ana } of people) {
          await waitForInbox({ to: ana.email, subject: SUBJECT.completed });
          expect(await inbox({ to: ana.email, subject: SUBJECT.completed })).toHaveLength(1);
        }
      }
    });

    it('RN10 - a conta excluída, ainda esperando a trava, não recebe e-mail de comissão, resumo nem RSVP', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await seedPayment({ weddingId, ownerId: ana.userId, status: 'refund_requested' });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      expect((await requestOf(ana.userId)).status).toBe('waiting_lock');
      // A comissão que libera depois da saída gera notificação para a conta excluída.
      await db.notification.create({
        data: {
          userId: ana.userId,
          weddingId,
          type: 'commission',
          groupKey: `commission:${randomUUID()}`,
          payload: [],
        },
      });
      const store = worker.get<CommissionEmailStore>(COMMISSION_EMAIL_STORE);
      expect(await store.dailyCandidates()).not.toContain(ana.userId);
      expect(await worker.get(CommissionEmails).send({ userId: ana.userId, mode: 'daily' })).toBe(
        false,
      );
      expect(await worker.get(PlannerDigest).send({ userId: ana.userId, now: new Date() })).toBe(
        false,
      );
      expect(
        await worker
          .get(RsvpEmails)
          .send({ userId: ana.userId, weddingId, mode: 'immediate', now: new Date() }),
      ).toEqual({ kind: 'skipped' });
      expect(await inbox({ to: ana.email, subject: 'Você tem comissão disponível' })).toHaveLength(
        0,
      );
      // Nenhuma falha gravada para ela: o job pulou a conta, não tentou e quebrou.
      expect(
        await db.applicationLog.count({
          where: { action: 'notification.email_failed', entityId: ana.userId },
        }),
      ).toBe(0);
    });
  });

  describe('RN13 - o único dono leva o casamento junto', () => {
    it('RN13 - o casamento é expurgado depois do acesso, na mesma rodada, sem trava', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();

      const purged = await wedding(weddingId);
      expect(purged.status).toBe('purged');
      expect(purged.accountDeletionRequestId).toBeNull();
      expect(purged.slug).toBeNull();
      expect(
        await db.applicationLog.count({
          where: { action: 'wedding.purged', weddingId, entityId: weddingId },
        }),
      ).toBe(1);
      expect(await db.partner.count({ where: { weddingId } })).toBe(0);
    });

    it('RN13 - os casamentos sem dono da cerimonialista saem junto', async () => {
      const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const first = await seedReferrerWedding({ db, referrerUserId: planner.userId });
      const second = await seedReferrerWedding({
        db,
        referrerUserId: planner.userId,
        status: 'awaiting_couple',
      });
      const cookie = await openSession({ app, userId: planner.userId });
      const email = (await user(planner.userId)).email!;
      await ask(cookie, email).expect(200);
      await due(planner.userId);
      await job();
      for (const { weddingId } of [first, second])
        expect((await wedding(weddingId)).status).toBe('purged');
    });
  });

  describe('RN12 - o casamento com outro dono fica', () => {
    it('RN12 - o contato do casal passa ao outro dono e o nome dela fica no casamento', async () => {
      const { ana, marcos, weddingId } = await twoOwners();
      expect((await wedding(weddingId)).contactEmail).toBe(ana.email.toLowerCase());
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();

      const kept = await wedding(weddingId);
      expect(kept.status).toBe('published');
      expect(kept.contactEmail).toBe(marcos.email.toLowerCase());
      // O nome de quem saiu fica no site (o do Partner).
      expect(
        (await db.partner.findFirstOrThrow({ where: { weddingId, slot: 1 } })).displayName,
      ).toBe('Ana');
    });
  });

  describe('RN11 e RN13 - cada trava segura só a lápide', () => {
    const cases = [
      { kind: 'refund_in_progress', status: 'refund_requested' },
      { kind: 'dispute', status: 'disputed' },
    ] as const;

    it.each(cases)(
      'RN11 - $kind: o acesso sai, o nome e o e-mail ficam, e a lápide vem quando a trava acaba',
      async ({ kind, status }) => {
        const { ana, weddingId } = await soleOwnerWedding();
        const paymentId = await seedPayment({ weddingId, ownerId: ana.userId, status });
        await ask(ana.cookie, ana.email).expect(200);
        await due(ana.userId);
        await job();

        const held = await user(ana.userId);
        expect(held.status).toBe('deleted');
        expect(held.email).toBe(ana.email.toLowerCase());
        expect(held.name).toBe('Ana Beatriz Moreira');
        const request = await requestOf(ana.userId);
        expect(request).toMatchObject({ status: 'waiting_lock', holdKind: kind });
        // O casamento espera, marcado, e o expurgo sem dono e o diário não o tocam.
        const marked = await wedding(weddingId);
        expect(marked.status).toBe('published');
        expect(marked.accountDeletionRequestId).toBe(request.id);
        await worker.get(PurgeRetainedWeddings).execute({ now: new Date(Date.now() + 400 * DAY) });
        await worker.get(PurgeOwnerlessWeddings).execute({ now: new Date(Date.now() + 400 * DAY) });
        expect((await wedding(weddingId)).status).toBe('published');
        // Rodar de novo com a trava não muda nada e não manda outro e-mail.
        await waitForInbox({ to: ana.email, subject: SUBJECT.ended });
        await job();
        expect((await requestOf(ana.userId)).status).toBe('waiting_lock');
        expect(await inbox({ to: ana.email, subject: SUBJECT.ended })).toHaveLength(1);

        // A trava acaba: a lápide sai na rodada seguinte.
        await db.payment.update({
          where: { id: paymentId },
          data: { status: 'refunded', refundOrigin: 'couple', refundedAt: new Date() },
        });
        await job();
        expect(await user(ana.userId)).toMatchObject({ email: null, name: null });
        expect((await wedding(weddingId)).status).toBe('purged');
        expect((await requestOf(ana.userId)).status).toBe('completed');
      },
    );

    it('RN11 - casamento bloqueado segura a lápide, e o repasse em processamento também', async () => {
      const blocked = await soleOwnerWedding();
      await ask(blocked.ana.cookie, blocked.ana.email).expect(200);
      await db.wedding.update({
        where: { id: blocked.weddingId },
        data: { blockedAt: new Date() },
      });
      await due(blocked.ana.userId);
      await job();
      expect(await requestOf(blocked.ana.userId)).toMatchObject({
        status: 'waiting_lock',
        holdKind: 'wedding_blocked',
      });
      await db.wedding.update({ where: { id: blocked.weddingId }, data: { blockedAt: null } });
      await job();
      expect((await requestOf(blocked.ana.userId)).status).toBe('completed');

      const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: planner.userId } });
      const pixKey = await db.referrerPixKey.create({
        data: {
          referrerId: referrer.id,
          keyType: 'email',
          keyEncrypted: 'cifrado',
          keyHash: `hash-${randomUUID()}`,
          keyMasked: 'jul***@gmail.com',
          status: 'active',
          confirmedAt: new Date(),
          activeFrom: new Date(),
        },
      });
      const payout = await db.payout.create({
        data: {
          referrerId: referrer.id,
          amountCents: 6000,
          status: 'processing',
          pixKeyId: pixKey.id,
          pixKeyMasked: pixKey.keyMasked,
          externalRef: `payout-${randomUUID()}`,
          idempotencyKey: randomUUID(),
          requestedAt: new Date(),
        },
      });
      const cookie = await openSession({ app, userId: planner.userId });
      const email = (await user(planner.userId)).email!;
      await ask(cookie, email).expect(200);
      await due(planner.userId);
      await job();
      expect(await requestOf(planner.userId)).toMatchObject({
        status: 'waiting_lock',
        holdKind: 'payout_processing',
      });
      await db.payout.update({
        where: { id: payout.id },
        data: { status: 'paid', paidAt: new Date() },
      });
      await job();
      expect((await requestOf(planner.userId)).status).toBe('completed');
    });

    it('RN11 - a janela do Desistir segura a lápide até o fim dela', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      await seedPayment({ weddingId, ownerId: ana.userId, status: 'paid', paidAt: new Date() });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      const request = await requestOf(ana.userId);
      expect(request).toMatchObject({ status: 'waiting_lock', holdKind: 'refund_window' });
      expect(request.holdUntil!.getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
      // Passada a janela (relógio injetado), a lápide sai.
      await job(new Date(Date.now() + 10 * DAY));
      expect((await requestOf(ana.userId)).status).toBe('completed');
    });
  });

  describe('S2 - o casamento esperando trava mostra o motivo (deletionHold)', () => {
    it('RN11 - a cerimonialista, o Admin e quem não tem vínculo leem a trava só pela função', async () => {
      const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const stranger = await seedReferrer({ db, kind: 'planner', name: 'Marta Dias' });
      const ana = await signedInUser({ app });
      const { weddingId } = await seedWedding({
        db,
        ownerId: ana.userId,
        collaboratorIds: [planner.userId],
      });
      await db.wedding.update({ where: { id: weddingId }, data: { status: 'published' } });
      const paymentId = await seedPayment({
        weddingId,
        ownerId: ana.userId,
        status: 'refund_requested',
      });
      const plannerCookie = await openSession({ app, userId: planner.userId });
      const strangerCookie = await openSession({ app, userId: stranger.userId });
      const readHold = async (cookie: string) => {
        const body = (await me(cookie).expect(200)).body as {
          memberships: { weddingId: string; lifecycle: { deletionHold: unknown } }[];
        };
        return body.memberships.find((membership) => membership.weddingId === weddingId)?.lifecycle
          .deletionHold;
      };
      const detail = (cookie: string) =>
        http().get(`/v1/me/weddings/${weddingId}`).set('Cookie', cookie);

      // Antes do pedido, sem trava, e a lista da cerimonialista já traz o campo.
      expect(await readHold(plannerCookie)).toBeNull();
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();

      const expected = { kind: 'refund_in_progress', until: null };
      expect(await readHold(plannerCookie)).toEqual(expected);
      const list = (await http().get('/v1/me/weddings').set('Cookie', plannerCookie).expect(200))
        .body as { weddings: { weddingId: string; deletionHold: unknown }[] };
      expect(list.weddings.find((row) => row.weddingId === weddingId)?.deletionHold).toEqual(
        expected,
      );
      expect((await detail(plannerCookie).expect(200)).body.deletionHold).toEqual(expected);

      // O Admin lê pelo backoffice; quem não tem vínculo nem enxerga o casamento.
      const admin = await staffUser({ app, role: 'admin' });
      const general = await http()
        .get(`/v1/admin/weddings/${weddingId}`)
        .set('Cookie', admin.cookie)
        .expect(200);
      expect(general.body.general.deletionHold).toEqual(expected);
      expect(await readHold(strangerCookie)).toBeUndefined();
      await detail(strangerCookie).expect(404);
      // Resolvida a trava, o motivo some (a lápide sai e o casamento é expurgado).
      await db.payment.update({
        where: { id: paymentId },
        data: { status: 'refunded', refundOrigin: 'couple', refundedAt: new Date() },
      });
      await job();
      expect((await wedding(weddingId)).status).toBe('purged');
    });

    it('RN11 - a janela do Desistir leva a data até a qual a trava dura', async () => {
      const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const ana = await signedInUser({ app });
      const { weddingId } = await seedWedding({
        db,
        ownerId: ana.userId,
        collaboratorIds: [planner.userId],
      });
      await db.wedding.update({ where: { id: weddingId }, data: { status: 'published' } });
      await seedPayment({ weddingId, ownerId: ana.userId, status: 'paid', paidAt: new Date() });
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      const cookie = await openSession({ app, userId: planner.userId });
      const { body } = await http()
        .get(`/v1/me/weddings/${weddingId}`)
        .set('Cookie', cookie)
        .expect(200);
      expect(body.deletionHold.kind).toBe('refund_window');
      expect(new Date(body.deletionHold.until as string).getTime()).toBeGreaterThan(
        Date.now() + 6 * DAY,
      );
    });
  });

  describe('os e-mails e a idempotência', () => {
    it('RN19 - véspera, acesso encerrado e concluído, cada um uma vez', async () => {
      const { ana, weddingId } = await soleOwnerWedding();
      const paymentId = await seedPayment({
        weddingId,
        ownerId: ana.userId,
        status: 'refund_requested',
      });
      await ask(ana.cookie, ana.email).expect(200);
      // A véspera: o fim do acesso é amanhã.
      await owner.query(
        `UPDATE account_deletion_requests SET access_ends_on = ($2::date + 1) WHERE user_id = $1`,
        [ana.userId, today()],
      );
      await job();
      await job();
      expect((await user(ana.userId)).status).toBe('active');
      await waitForInbox({ to: ana.email, subject: SUBJECT.eve });

      await due(ana.userId);
      await job();
      await job();
      await waitForInbox({ to: ana.email, subject: SUBJECT.ended });
      await db.payment.update({
        where: { id: paymentId },
        data: { status: 'refunded', refundOrigin: 'couple', refundedAt: new Date() },
      });
      await job();
      await waitForInbox({ to: ana.email, subject: SUBJECT.completed });
      for (const subject of [SUBJECT.eve, SUBJECT.ended, SUBJECT.completed])
        expect(await inbox({ to: ana.email, subject })).toHaveLength(1);
    });

    it('492(2) - bloqueada depois do pedido, a véspera manda desistir por escrito, sem botão', async () => {
      const ana = await signedInUser({ app });
      await ask(ana.cookie, ana.email).expect(200);
      await db.user.update({ where: { id: ana.userId }, data: { status: 'blocked' } });
      await owner.query(
        `UPDATE account_deletion_requests SET access_ends_on = ($2::date + 1) WHERE user_id = $1`,
        [ana.userId, today()],
      );
      await job();
      const [mail] = await waitForInbox({ to: ana.email, subject: SUBJECT.eve });
      const text = await messageText({ id: mail.ID });
      expect(text).toContain('Para desistir, escreva para privacidade@kore.com.br até');
      expect(text).not.toContain('Cancelar a exclusão');
    });

    it('RN10 - rodar duas vezes não repete nada', async () => {
      const { ana } = await twoOwners();
      await ask(ana.cookie, ana.email).expect(200);
      await due(ana.userId);
      await job();
      const logs = () => db.applicationLog.count({ where: { entityId: ana.userId } });
      const before = await logs();
      await job();
      expect(await logs()).toBe(before);
    });
  });

  describe('o Cancelar e o job em paralelo', () => {
    it('RN09, RN10 - o Cancelar que chega antes do job vence; o job, antes, também vence', async () => {
      const first = await soleOwnerWedding();
      await ask(first.ana.cookie, first.ana.email).expect(200);
      await due(first.ana.userId);
      await cancel(first.ana.cookie).expect(204);
      await job();
      expect((await user(first.ana.userId)).status).toBe('active');
      expect((await wedding(first.weddingId)).status).toBe('published');

      const second = await soleOwnerWedding();
      await ask(second.ana.cookie, second.ana.email).expect(200);
      await due(second.ana.userId);
      await job();
      // O acesso já saiu: o Cancelar não desfaz, e a sessão nem vale mais.
      expect((await cancel(second.ana.cookie)).status).toBe(401);
      expect((await user(second.ana.userId)).status).toBe('deleted');
    });

    it('RN09, RN10 - disputados ao mesmo tempo, só um dos dois acontece, nunca meio a meio', async () => {
      for (let round = 0; round < 3; round++) {
        const { ana, weddingId } = await soleOwnerWedding();
        await ask(ana.cookie, ana.email).expect(200);
        await due(ana.userId);
        const [canceled] = await Promise.all([cancel(ana.cookie), job()]);
        const after = await user(ana.userId);
        if (canceled.status === 204) {
          // O Cancelar ganhou: nada saiu.
          expect(after.status).toBe('active');
          expect((await wedding(weddingId)).accountDeletionRequestId).toBeNull();
          expect(
            await db.membership.count({ where: { userId: ana.userId, removedAt: null } }),
          ).toBe(1);
        } else {
          // O job ganhou: o acesso saiu inteiro.
          expect(after.status).toBe('deleted');
          expect(
            await db.membership.count({ where: { userId: ana.userId, removedAt: null } }),
          ).toBe(0);
        }
      }
    });
  });
});
