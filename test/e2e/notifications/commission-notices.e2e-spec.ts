import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { ReleaseCommissions } from '@/modules/billing/application/payouts/release-commissions.use-case';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { CommissionEmails } from '@/modules/notifications/application/commission-emails.use-case';
import { COMMISSION_EMAIL_STORE } from '@/modules/notifications/application/ports/commission-email-store.port';
import type { CommissionEmailStore } from '@/modules/notifications/application/ports/commission-email-store.port';
import { PUSH_STORE } from '@/modules/notifications/application/ports/push-store.port';
import type { PushTarget } from '@/modules/notifications/application/ports/push-sender.port';
import { RsvpPush } from '@/modules/notifications/application/rsvp-push.use-case';
import { AppConfigService } from '@/shared/config/app-config.service';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, waitForInbox } from '../support/harness/mailpit';
import { publishByPayment } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { openSession, signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? 'http://localhost:8025';

/**
 * Os avisos da comissão disponível (Comissões do indicador RN09; decisão 242):
 * o item na central da cerimonialista, o push sem valor e o e-mail "Você tem
 * comissão disponível" pela preferência geral (Na hora, Resumo diário, Desligado).
 */
describe('Comissão disponível: central, push e e-mail (Comissões RN09; decisão 242; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 4 });
  const endDate = addMonths({ day: eventDate, months: 3 });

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

  /**
   * Juliana indicou Ana pelo link (sem colaborar no casamento), Ana pagou e a
   * rodada liberou a comissão. `email`: a preferência geral `commission`. A comissão fica abaixo
   * do mínimo do repasse, para sair só o aviso dela.
   */
  async function released({
    email,
    amountCents = 3000,
  }: { email?: 'off' | 'immediate' | 'daily'; amountCents?: number } = {}) {
    const juliana = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: juliana.userId } });
    const { email: address } = await db.user.findUniqueOrThrow({
      where: { id: juliana.userId },
      select: { email: true },
    });
    if (email)
      await db.notificationPreference.create({
        data: { userId: juliana.userId, weddingId: null, type: 'commission', email },
      });
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        eventDate: new Date(`${eventDate}T00:00:00Z`),
        referrerId: referrer.id,
        referralSource: 'referral_link',
      },
    });
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const commission = await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
      data: { amountCents },
    });
    const now = new Date(commission.availableAt.getTime() + 60_000);
    await worker.get(ReleaseCommissions).execute({ now, referrerId: referrer.id });
    return { ...juliana, address: address!, weddingId, commission, now };
  }

  async function text(id: string): Promise<string> {
    const response = await fetch(`${MAILPIT_API_URL}/api/v1/message/${id}`);
    return ((await response.json()) as { Text: string }).Text;
  }

  it('RN09 - o item na central dela (sem colaborar), com o filtro Comissão', async () => {
    const juliana = await released();
    const cookie = await openSession({ app, userId: juliana.userId });

    const all = await http()
      .get('/v1/me/notifications')
      .query({ scope: 'planner' })
      .set('Cookie', cookie)
      .expect(200);
    // A publicação também avisa quem indicou (Notificações da cerimonialista RN03).
    expect((all.body.items as { type: string }[]).map((item) => item.type).sort()).toEqual([
      'commission',
      'wedding_published',
    ]);
    const filtered = await http()
      .get('/v1/me/notifications')
      .query({ scope: 'planner', type: 'commission' })
      .set('Cookie', cookie)
      .expect(200);
    expect(filtered.body.items).toEqual([
      expect.objectContaining({
        type: 'commission',
        weddingId: juliana.weddingId,
        partnerNames: ['Ana', 'Marcos'],
        // Os campos do CommissionEntryResponse do contrato, nem mais nem menos (decisão 316(13)).
        payload: [
          {
            commissionId: juliana.commission.id,
            amountCents: juliana.commission.amountCents,
            partnerNames: ['Ana', 'Marcos'],
            total: 1,
            at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          },
        ],
      }),
    ]);
  });

  it('decisão 242 - Na hora: um e-mail na rodada da liberação, sem valor', async () => {
    const juliana = await released({ email: 'immediate' });

    const [mail] = await waitForInbox({ to: juliana.address });
    expect(mail.Subject).toBe('Você tem comissão disponível');
    const body = await text(mail.ID);
    expect(body).toContain('Olá, Juliana.');
    expect(body).toContain('Uma comissão ficou disponível. Veja o valor no Kore.');
    expect(body).toContain('/cerimonialista/comissoes');
    expect(body).not.toMatch(/R\$/);
    // O mesmo cursor: o Resumo diário não repete o que já foi na hora.
    expect(
      await worker.get(CommissionEmails).send({ userId: juliana.userId, mode: 'immediate' }),
    ).toBe(false);
  });

  it('526(4) - a comissão que leva o saldo ao mínimo: um e-mail só, o do saldo, sem valor', async () => {
    const juliana = await released({ email: 'immediate', amountCents: 6000 });
    const [mail] = await waitForInbox({ to: juliana.address });
    expect(mail.Subject).toBe('Seu saldo chegou ao mínimo do repasse');
    expect(await text(mail.ID)).not.toMatch(/R\$/);
    expect(await inbox({ to: juliana.address })).toHaveLength(1);
  });

  it('decisão 242 - Resumo diário (o padrão): um e-mail às 20h e não de novo; Desligado, nenhum', async () => {
    const juliana = await released();
    const store = worker.get<CommissionEmailStore>(COMMISSION_EMAIL_STORE);
    const emails = worker.get(CommissionEmails);

    // O "Na hora" da rodada não manda em Resumo diário.
    expect(await emails.send({ userId: juliana.userId, mode: 'immediate' })).toBe(false);
    expect(await store.dailyCandidates()).toContain(juliana.userId);
    expect(await emails.send({ userId: juliana.userId, mode: 'daily' })).toBe(true);
    const [mail] = await waitForInbox({ to: juliana.address });
    expect(mail.Subject).toBe('Você tem comissão disponível');
    expect(await store.dailyCandidates()).not.toContain(juliana.userId);
    expect(await emails.send({ userId: juliana.userId, mode: 'daily' })).toBe(false);

    const off = await released({ email: 'off' });
    expect(await store.dailyCandidates()).not.toContain(off.userId);
    expect(await emails.send({ userId: off.userId, mode: 'daily' })).toBe(false);
    expect(await inbox({ to: off.address })).toHaveLength(0);
  });

  it('decisão 509(4) - com o e-mail marcado, a comissão espera; sem a marca, sai', async () => {
    const juliana = await released();
    const emails = worker.get(CommissionEmails);
    const mark = (data: { emailIssue: 'bounce' | null; emailIssueAt: Date | null }) =>
      db.user.update({ where: { id: juliana.userId }, data });

    await mark({ emailIssue: 'bounce', emailIssueAt: new Date() });
    expect(await emails.send({ userId: juliana.userId, mode: 'daily' })).toBe(false);

    await mark({ emailIssue: null, emailIssueAt: null });
    expect(await emails.send({ userId: juliana.userId, mode: 'daily' })).toBe(true);
    expect(await waitForInbox({ to: juliana.address })).toHaveLength(1);
  });

  it('RN09 - o push sem valor, que abre Comissões', async () => {
    const juliana = await released();
    await db.notificationPreference.create({
      data: { userId: juliana.userId, weddingId: null, type: 'commission', push: true },
    });
    const session = await db.session.create({
      data: {
        userId: juliana.userId,
        tokenHash: randomBytes(32).toString('hex'),
        expiresAt: new Date(Date.now() + 86_400_000),
        lastSeenAt: new Date(),
        authenticatedAt: new Date(),
        authMethod: 'email',
      },
    });
    await db.pushSubscription.create({
      data: {
        userId: juliana.userId,
        sessionId: session.id,
        endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(12).toString('hex')}`,
        p256dh: 'p',
        auth: 'a',
      },
    });
    const calls: { target: PushTarget; payload: Record<string, unknown> }[] = [];
    const push = new RsvpPush(
      worker.get(PUSH_STORE),
      {
        enabled: () => true,
        send: ({ target, payload }) => {
          calls.push({ target, payload: JSON.parse(payload) as Record<string, unknown> });
          return Promise.resolve('sent' as const);
        },
      },
      worker.get(AppConfigService),
    );

    await push.send({
      userId: juliana.userId,
      weddingId: juliana.weddingId,
      type: 'commission',
      now: new Date(),
    });

    expect(calls.map((call) => call.payload)).toEqual([
      {
        title: 'Kore',
        body: 'Comissão de Ana e Marcos disponível para repasse',
        tag: `commission:${juliana.commission.id}`,
        url: expect.stringMatching(/\/cerimonialista\/comissoes$/),
      },
    ]);
  });
});
