import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import {
  COMMISSION_RELEASE,
  type CommissionRelease,
} from '@/modules/billing/application/ports/commission-release.port';
import {
  PAYMENT_LEDGER,
  type PaymentLedger,
} from '@/modules/billing/application/ports/payment-ledger.port';
import { SyncPaymentWithGateway } from '@/modules/billing/application/payments/sync-payment.use-case';
import { ReleaseCommissions } from '@/modules/billing/application/payouts/release-commissions.use-case';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { CommissionEmails } from '@/modules/notifications/application/commission-emails.use-case';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import {
  devPaymentEvent,
  expectStatus,
  payForPublication,
  publishByPayment,
} from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { waitUntilBlockedBy } from '../support/harness/lock-wait';
import { inbox, waitForInbox } from '../support/harness/mailpit';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
const DAY = 86_400_000;

/** A comissão do cartão parcelado sai por parcela (decisões 521, 524 e 526). */
describe('A comissão dividida pelas parcelas (Comissões RN01 a RN09; decisão 524; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  let holder: Client;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 4 });
  const endDate = addMonths({ day: eventDate, months: 3 });

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
    holder = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await holder.connect();
  });

  afterAll(async () => {
    await holder?.end();
    await worker?.close();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());

  /** Juliana, com os dados para receber: pode pedir repasse. */
  async function juliana() {
    const { userId } = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const { id: referrerId } = await db.referrer.update({
      where: { userId },
      data: {
        taxIdType: 'cpf',
        taxIdEncrypted: 'cifrado',
        taxIdHash: `hash-${randomUUID()}`,
        taxIdHashVersion: 1,
      },
    });
    await db.referrerPixKey.create({
      data: {
        id: uuidV7(),
        referrerId,
        keyType: 'email',
        keyEncrypted: 'cifrado',
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'jul***@prado.com.br',
        status: 'active',
        confirmedAt: new Date(),
        activeFrom: new Date(),
      },
    });
    return { userId, referrerId };
  }

  async function referredWedding(referrerId: string) {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        eventDate: new Date(`${eventDate}T00:00:00Z`),
        referrerId,
        referralSource: 'referral_link',
      },
    });
    return { cookie: ana.cookie, weddingId };
  }

  async function published({ installments = 12, referrer }: PublishedArgs = {}) {
    const person = referrer ?? (await juliana());
    const { cookie, weddingId } = await referredWedding(person.referrerId);
    const { paymentId } = await publishByPayment({ app, cookie, weddingId, endDate, installments });
    return { ...person, weddingId, paymentId };
  }
  interface PublishedArgs {
    installments?: number;
    referrer?: { userId: string; referrerId: string };
  }

  const emit = async (paymentId: string, event: string, body: object = {}) =>
    expectStatus(await devPaymentEvent({ app, paymentId, event, body }), 200);
  const receive = (paymentId: string, installment: number) =>
    emit(paymentId, 'installment-received', { installment });
  const parts = (paymentId: string) =>
    db.commission.findMany({ where: { paymentId }, orderBy: { installmentNumber: 'asc' } });
  const statuses = async (paymentId: string) => (await parts(paymentId)).map((part) => part.status);
  const later = (days: number) => new Date(Date.now() + days * DAY);
  const release = (referrerId: string, days = 31) =>
    worker.get(ReleaseCommissions).execute({ now: later(days), referrerId });
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const notices = async (userId: string) =>
    (
      await db.notification.findMany({
        where: { userId, type: 'commission' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    ).map(({ payload }) => (payload as Record<string, unknown>[])[0]);
  const admin = async () => (await staffUser({ app, role: 'admin' })).cookie;
  const commissionAction = (cookie: string, id: string, action: 'block' | 'unblock') =>
    http()
      .post(`/v1/admin/commissions/${id}/${action}`)
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Casamento em análise' });

  it('RN01 - em 12x nascem 12 partes que fecham a comissão e a base, presas à previsão de cada parcela; confirmar de novo não repete', async () => {
    const { paymentId } = await published();
    await emit(paymentId, 'confirm', { repeat: 3 });
    const payment = await db.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { installmentRows: { orderBy: { number: 'asc' } } },
    });
    const rows = await parts(paymentId);
    const base = payment.amountCents - payment.installmentInterestCents;
    expect(rows.map((part) => part.installmentNumber)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    expect(sum(rows.map((part) => part.baseAmountCents))).toBe(base);
    expect(sum(rows.map((part) => part.amountCents))).toBe(Math.floor((base * 20 + 50) / 100));
    expect(new Set(rows.map((part) => part.installmentCount))).toEqual(new Set([12]));
    expect(rows.every((part) => part.status === 'pending' && part.receivedAt === null)).toBe(true);
    expect(rows.map((part) => part.availableAt)).toEqual(
      payment.installmentRows.map((row) => row.expectedAt),
    );
  });

  async function applyByAdmin(paymentId: string) {
    const { userId: adminUserId } = await staffUser({ app, role: 'admin' });
    const now = new Date();
    expect(
      await app
        .get(SyncPaymentWithGateway)
        .applyByAdmin({ paymentId, adminUserId, reason: 'Valor conferido', now }),
    ).toBe('applied');
  }

  /** Um cartão em 12x ainda não confirmado, cuja comissão será de 3 centavos. */
  async function threeCents() {
    const person = await juliana();
    const { cookie, weddingId } = await referredWedding(person.referrerId);
    const created = expectStatus(
      await payForPublication({ app, cookie, weddingId, endDate, installments: 12 }),
      201,
    );
    const paymentId = created.body.paymentId as string;
    // Um valor que a tabela de preços não tem: só para a comissão caber em menos partes.
    // A base é o total menos os juros: 15 centavos, e 20% deles são 3. O desconto fecha a conta.
    const before = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const interest = before.amountCents - 15;
    await db.payment.update({
      where: { id: paymentId },
      data: {
        installmentInterestCents: interest,
        capDiscountCents: before.capDiscountCents + interest - before.installmentInterestCents,
      },
    });
    return paymentId;
  }

  it('524(2) - as parcelas que entraram antes não recebem as partes, que são das três últimas', async () => {
    const paymentId = await threeCents();
    // O valor não confere: o pagamento espera o Admin, e as parcelas entram sem a comissão.
    await emit(paymentId, 'confirm', { amountCents: 100 });
    for (const number of [1, 2, 10]) await receive(paymentId, number);
    expect(await parts(paymentId)).toEqual([]);
    await applyByAdmin(paymentId);
    expect((await parts(paymentId)).map((part) => part.receivedAt !== null)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('524(8) - quem já tem a comissão antiga, 1 de 1, não ganha partes se ela for pedida de novo', async () => {
    const { paymentId, weddingId } = await published({ installments: 3 });
    const [first] = await parts(paymentId);
    await db.commission.deleteMany({ where: { paymentId } });
    await db.commission.create({ data: { ...first, installmentCount: 1, holdUntil: null } });
    await app
      .get(BackofficeTransaction)
      .run(() =>
        app
          .get<PaymentLedger>(PAYMENT_LEDGER)
          .createCommission({ weddingId, paymentId, now: new Date() }),
      );
    expect(await parts(paymentId)).toHaveLength(1);
  });

  it('524(2) - comissão de 3 centavos em 12x: três partes, nas três últimas parcelas, e o pagamento confirma', async () => {
    const paymentId = await threeCents();
    await emit(paymentId, 'confirm');
    expect((await parts(paymentId)).map((part) => part.amountCents)).toEqual([1, 1, 1]);
    await receive(paymentId, 9);
    expect((await parts(paymentId)).map((part) => part.receivedAt !== null)).toEqual([
      false,
      false,
      false,
    ]);
    await receive(paymentId, 10);
    expect((await parts(paymentId)).map((part) => part.receivedAt !== null)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('524(1) - fora de ordem e repetida: cada parcela libera só a sua parte, no prazo mínimo', async () => {
    const { paymentId, referrerId } = await published({ installments: 3 });
    await receive(paymentId, 2);
    const [, before] = await parts(paymentId);
    await emit(paymentId, 'installment-received', { installment: 2, repeat: 3 });
    const [, second] = await parts(paymentId);
    expect(second).toEqual(before);
    // Adiantada, a parcela não adianta a comissão: vale o prazo de 30 dias.
    expect(second.availableAt).toEqual(second.holdUntil);
    expect(await release(referrerId, 28)).toEqual({ released: 0 });
    expect(await release(referrerId)).toEqual({ released: 1 });
    expect(await statuses(paymentId)).toEqual(['pending', 'available', 'pending']);
  });

  it('524(1) - as parcelas que entraram antes de existir a comissão já nascem recebidas', async () => {
    const person = await juliana();
    const { cookie, weddingId } = await referredWedding(person.referrerId);
    const created = expectStatus(
      await payForPublication({ app, cookie, weddingId, endDate, installments: 3 }),
      201,
    );
    const paymentId = created.body.paymentId as string;
    await emit(paymentId, 'confirm', { amountCents: 100 });
    await receive(paymentId, 1);
    expect(await parts(paymentId)).toEqual([]);
    await applyByAdmin(paymentId);
    const { receivedAt } = await db.paymentInstallment.findFirstOrThrow({
      where: { paymentId, number: 1 },
    });
    expect((await parts(paymentId)).map((part) => part.receivedAt)).toEqual([
      receivedAt,
      null,
      null,
    ]);
  });

  it('RN06 - a parcela que entra com a parte retida fica gravada, e a contestação ganha volta cada parte ao seu prazo', async () => {
    const { paymentId, referrerId } = await published({ installments: 3 });
    await emit(paymentId, 'dispute');
    await receive(paymentId, 1);
    expect(await statuses(paymentId)).toEqual(['held', 'held', 'held']);
    expect((await parts(paymentId))[0].receivedAt).not.toBeNull();
    expect(await release(referrerId)).toEqual({ released: 0 });
    await emit(paymentId, 'dispute-won');
    expect(await statuses(paymentId)).toEqual(['pending', 'pending', 'pending']);
    expect(await release(referrerId)).toEqual({ released: 1 });
    expect(await statuses(paymentId)).toEqual(['available', 'pending', 'pending']);
  });

  it('B10-4 e 296(3) - Bloquear e Desbloquear pela primeira parte, já paga, valem para as outras, com um log por parte', async () => {
    const { paymentId, referrerId } = await published({ installments: 3 });
    await receive(paymentId, 1);
    await release(referrerId);
    const [first, ...open] = await parts(paymentId);
    await db.commission.update({
      where: { id: first.id },
      data: { status: 'paid', paidAt: new Date() },
    });
    const cookie = await admin();
    expect(
      (expectStatus(await commissionAction(cookie, first.id, 'block'), 200).body as object) ?? {},
    ).toEqual({ status: 'blocked', heldPayoutId: null });
    expect(await statuses(paymentId)).toEqual(['paid', 'blocked', 'blocked']);

    // A parcela entra com a parte bloqueada: fica gravada e não libera.
    await receive(paymentId, 2);
    expect(await release(referrerId, 70)).toEqual({ released: 0 });
    expect((await parts(paymentId))[1]).toMatchObject({
      status: 'blocked',
      receivedAt: expect.any(Date),
    });

    expect(expectStatus(await commissionAction(cookie, first.id, 'unblock'), 200).body).toEqual({
      status: 'pending',
      weddingBlocked: false,
    });
    expect(await statuses(paymentId)).toEqual(['paid', 'pending', 'pending']);
    for (const action of ['commission.blocked', 'commission.unblocked']) {
      const logs = await db.applicationLog.findMany({
        where: { action, actorKind: 'admin', entityId: { in: [first, ...open].map((p) => p.id) } },
      });
      expect(logs.map((log) => log.entityId).sort()).toEqual(open.map((part) => part.id).sort());
    }
    expect(expectStatus(await commissionAction(cookie, first.id, 'unblock'), 409).body.error).toBe(
      'COMMISSION_NOT_BLOCKABLE',
    );
  });

  it('RN05 e 524(3) - a contestação perdida de um pagamento com parte já paga: ajuste na paga, estorno nas outras, e o alerta diz em quantas partes era', async () => {
    const { paymentId, referrerId } = await published({ installments: 3 });
    await receive(paymentId, 1);
    await release(referrerId);
    const [first] = await parts(paymentId);
    await db.commission.update({
      where: { id: first.id },
      data: { status: 'paid', paidAt: new Date() },
    });
    await emit(paymentId, 'dispute');
    expect(await statuses(paymentId)).toEqual(['paid', 'held', 'held']);
    await emit(paymentId, 'dispute-lost', { repeat: 2 });
    expect(await statuses(paymentId)).toEqual(['paid', 'reversed', 'reversed']);
    const adjustments = await db.commissionAdjustment.findMany({ where: { referrerId } });
    expect(adjustments.map((row) => [row.commissionId, row.amountCents, row.reason])).toEqual([
      [first.id, -first.amountCents, 'chargeback'],
    ]);
    const alert = await db.alert.findFirstOrThrow({
      where: { type: 'dispute_lost', entityId: paymentId },
    });
    expect(alert.data).toMatchObject({ commissionParts: 3 });
    // A parcela que entra depois não devolve nada.
    await receive(paymentId, 2);
    expect(await release(referrerId, 70)).toEqual({ released: 0 });
  });

  it('524(5) e 526(4) - um aviso por pagamento e outro ao passar do mínimo: dois itens na central e um e-mail só', async () => {
    const { paymentId, referrerId, userId, weddingId } = await published({ installments: 3 });
    await db.notificationPreference.create({
      data: { userId, weddingId: null, type: 'commission', email: 'immediate' },
    });
    const { email } = await db.user.findUniqueOrThrow({ where: { id: userId } });
    const [first, second] = await parts(paymentId);
    const adjust = (amountCents: number) =>
      db.commissionAdjustment.create({
        data: { id: uuidV7(), referrerId, amountCents, reason: 'manual', note: 'Campanha' },
      });

    // Faltando um centavo para o mínimo: só o aviso da parte.
    await adjust(4999 - first.amountCents);
    await receive(paymentId, 1);
    await release(referrerId);
    const at = expect.any(String) as string;
    const released = {
      commissionId: first.id,
      amountCents: first.amountCents,
      partnerNames: ['Ana', 'Marcos'],
      total: 3,
      at,
    };
    expect(await notices(userId)).toEqual([released]);
    expect(await waitForInbox({ to: email! })).toEqual([
      expect.objectContaining({ Subject: 'Você tem comissão disponível' }),
    ]);

    // A segunda parte não repete o aviso do pagamento, e completa o mínimo.
    const other = await published({ installments: 2, referrer: { userId, referrerId } });
    await receive(paymentId, 2);
    await receive(other.paymentId, 1);
    await release(referrerId, 32);
    const [otherFirst] = await parts(other.paymentId);
    const minimum = {
      kind: 'payout_minimum',
      amountCents: 4999 + second.amountCents + otherFirst.amountCents,
      at,
    };
    expect(await notices(userId)).toEqual([
      released,
      expect.objectContaining({ commissionId: otherFirst.id, total: 2 }),
      minimum,
    ]);
    await waitForSubject({ to: email!, subject: 'Seu saldo chegou ao mínimo do repasse' });
    expect(await inbox({ to: email! })).toHaveLength(2);
    expect(await worker.get(CommissionEmails).send({ userId, mode: 'immediate' })).toBe(false);

    // Já acima do mínimo, outra parte não avisa de novo.
    await receive(paymentId, 3);
    await release(referrerId, 33);
    expect(await notices(userId)).toHaveLength(3);

    // A central mostra os dois formatos pelo mesmo tipo.
    const center = await http()
      .get('/v1/me/notifications')
      .query({ scope: 'planner', type: 'commission' })
      .set('Cookie', await openSession({ app, userId }))
      .expect(200);
    const items = center.body.items as { weddingId: string; payload: object[] }[];
    expect(items.flatMap((item) => item.payload)).toEqual(
      expect.arrayContaining([released, minimum]),
    );
    expect(items.map((item) => item.weddingId)).toContain(weddingId);
  });

  it('524 - na fila do Admin, as partes presas de um pagamento no mesmo repasse são uma linha só', async () => {
    const { paymentId, referrerId, userId } = await published({ installments: 3 });
    for (const number of [1, 2]) await receive(paymentId, number);
    await release(referrerId);
    await db.commissionAdjustment.create({
      data: { id: uuidV7(), referrerId, amountCents: 5000, reason: 'manual', note: 'Campanha' },
    });
    const [first, second] = await parts(paymentId);
    const held = first.amountCents + second.amountCents;
    await askPayout(userId, held + 5000).then((response) => expectStatus(response, 201));
    await emit(paymentId, 'dispute');
    const queue = await http()
      .get('/v1/admin/payouts')
      .query({ status: 'held', referrerId })
      .set('Cookie', await admin())
      .expect(200);
    expect(queue.body.items).toHaveLength(1);
    expect(queue.body.items[0].heldCommissions).toEqual([
      expect.objectContaining({ amountCents: held, status: 'held' }),
    ]);
  });

  it('a rodada não espera o casamento que só tem partes futuras: travado por outro, as vencidas liberam', async () => {
    const person = await juliana();
    const future = await published({ installments: 4, referrer: person });
    const due = await published({ installments: 4, referrer: person });
    await receive(due.paymentId, 1);
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM weddings WHERE id = ${future.weddingId}::uuid FOR UPDATE`;
        expect(await release(person.referrerId)).toEqual({ released: 1 });
      },
      { timeout: 15_000 },
    );
    expect(await statuses(due.paymentId)).toEqual(['available', 'pending', 'pending', 'pending']);
    expect(new Set(await statuses(future.paymentId))).toEqual(new Set(['pending']));
  });

  it('o casamento ocupado fica para a próxima rodada, e as vencidas dos outros liberam', async () => {
    const person = await juliana();
    const busy = await published({ installments: 4, referrer: person });
    const free = await published({ installments: 4, referrer: person });
    for (const { paymentId } of [busy, free]) await receive(paymentId, 1);
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM weddings WHERE id = ${busy.weddingId}::uuid FOR UPDATE`;
        // O processamento da parcela ainda pode segurar o casamento livre e o Referrer por um
        // instante: só depois dele o ocupado é um só.
        await holder.query('SELECT 1 FROM weddings WHERE id = $1 FOR UPDATE', [free.weddingId]);
        await holder.query('SELECT 1 FROM referrers WHERE id = $1 FOR UPDATE', [person.referrerId]);
        // Antes da última tentativa o indicador espera inteiro: dividido, o aviso do mínimo
        // sairia com o saldo pela metade.
        const whole = await worker.get<CommissionRelease>(COMMISSION_RELEASE).release({
          now: later(31),
          referrerId: person.referrerId,
          partial: false,
        });
        expect(whole).toMatchObject({ released: [], notices: [] });
        expect(whole.skipped).toHaveLength(2);
        expect(await release(person.referrerId)).toEqual({ released: 1 });
      },
      { timeout: 15_000 },
    );
    expect((await statuses(free.paymentId))[0]).toBe('available');
    expect((await statuses(busy.paymentId))[0]).toBe('pending');
    expect(await release(person.referrerId)).toEqual({ released: 1 });
    expect((await statuses(busy.paymentId))[0]).toBe('available');
  });

  /** Outra conexão segura o Referrer, como o pedido de repasse e o estorno fazem. */
  async function holdingReferrer(referrerId: string, work: () => Promise<void>) {
    await holder.query('BEGIN');
    try {
      await holder.query('SELECT 1 FROM referrers WHERE id = $1 FOR UPDATE', [referrerId]);
      await work();
    } finally {
      await holder.query('ROLLBACK');
    }
  }

  it('G2 - a rodada trava o Referrer antes das comissões: com ele ocupado, não libera nada dele', async () => {
    const { paymentId, referrerId } = await published({ installments: 4 });
    await receive(paymentId, 1);
    await holdingReferrer(referrerId, async () => {
      expect(await release(referrerId)).toEqual({ released: 0 });
      expect((await statuses(paymentId))[0]).toBe('pending');
    });
    expect(await release(referrerId)).toEqual({ released: 1 });
  });

  it('G2 - a parcela que entra trava o Referrer antes das comissões: espera quem o segura', async () => {
    const { paymentId, referrerId } = await published({ installments: 4 });
    let entry: Promise<unknown> = Promise.resolve();
    await holdingReferrer(referrerId, async () => {
      entry = receive(paymentId, 1);
      await waitUntilBlockedBy({ holder });
      expect((await parts(paymentId))[0].receivedAt).toBeNull();
    });
    await entry;
    expect((await parts(paymentId))[0].receivedAt).not.toBeNull();
  });

  it('a rodada, o pedido de repasse, a parcela e o estorno juntos: nada trava, e o repasse bate com o que leva', async () => {
    for (let round = 0; round < 6; round++) {
      const person = await juliana();
      const [one, two] = [
        await published({ installments: 4, referrer: person }),
        await published({ installments: 4, referrer: person }),
      ];
      await db.commissionAdjustment.create({
        data: {
          id: uuidV7(),
          referrerId: person.referrerId,
          amountCents: 6000,
          reason: 'manual',
          note: 'Campanha',
        },
      });
      for (const { paymentId } of [one, two])
        for (const number of [1, 2]) await receive(paymentId, number);

      const results = await Promise.allSettled([
        release(person.referrerId),
        emit(one.paymentId, 'dispute'),
        askPayout(person.userId, 6000),
        receive(two.paymentId, 3),
        release(person.referrerId),
        commissionAction(await admin(), (await parts(two.paymentId))[0].id, 'block'),
      ]);
      expect(results.filter(({ status }) => status === 'rejected')).toEqual([]);

      expect(new Set(await statuses(one.paymentId))).toEqual(new Set(['held']));
      expect(new Set(await statuses(two.paymentId))).toEqual(new Set(['blocked']));
      expect((await parts(two.paymentId)).map((part) => part.receivedAt !== null)).toEqual([
        true,
        true,
        true,
        false,
      ]);
      for (const payout of await db.payout.findMany({
        where: { referrerId: person.referrerId },
        include: { commissions: true, adjustments: true },
      }))
        expect(payout.amountCents).toBe(
          sum([...payout.commissions, ...payout.adjustments].map((row) => row.amountCents)),
        );
    }
  }, 60_000);

  async function askPayout(userId: string, expectedAmountCents: number) {
    return http()
      .post('/v1/me/referrer/payouts')
      .set('Cookie', await openSession({ app, userId }))
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ expectedAmountCents });
  }

  async function waitForSubject({ to, subject }: { to: string; subject: string }) {
    const deadline = Date.now() + 10_000;
    while (!(await inbox({ to })).some((mail) => mail.Subject === subject)) {
      if (Date.now() > deadline) throw new Error(`O e-mail "${subject}" não chegou.`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
});
