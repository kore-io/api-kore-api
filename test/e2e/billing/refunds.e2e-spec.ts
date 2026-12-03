import { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import type { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import request from 'supertest';
import { ProcessRefund } from '@/modules/billing/application/refunds/process-refund.use-case';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { PAYMENT_REFUNDS_QUEUE } from '@/modules/billing/infrastructure/jobs/refunds.queue';
import { LocalGatewayStore } from '@/modules/billing/infrastructure/backoffice/local-gateway/local-gateway.store';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { waitForInbox } from '../support/harness/mailpit';
import {
  devPaymentEvent,
  expectStatus,
  payForExtension,
  publishByPayment,
  seedPaidExtension,
} from '../support/factories/payments';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
const DAY = 86_400_000;
const day = (value: string) => new Date(`${value}T00:00:00Z`);

/**
 * Pagamentos e arrependimento (RN02 a RN05, RN07 e RN08) pela API e pelo
 * worker, com o adaptador local: o pedido muda o site na hora; o estorno sai
 * por job e é confirmado (ou recusado) pela rota dev. As extensões são semeadas
 * no banco (o pagamento de extensão entra no PR do ciclo de vida).
 */
describe('Pagamentos e arrependimento (RN02 a RN08; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  let gateway: LocalGatewayStore;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 4 });
  const endDate = addMonths({ day: eventDate, months: 3 });

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
    gateway = app.get(LocalGatewayStore);
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  async function published() {
    const ana = await signedInUser({ app });
    const marcos = await signedInUser({ app, name: 'Marcos Lima' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    await db.membership.create({ data: { weddingId, userId: marcos.userId, role: 'owner' } });
    await db.wedding.update({ where: { id: weddingId }, data: { eventDate: day(eventDate) } });
    const { paymentId } = await publishByPayment({
      app,
      cookie: ana.cookie,
      weddingId,
      endDate,
    });
    return { ana, marcos, juliana, weddingId, paymentId };
  }

  const refund = (cookie: string, weddingId: string, paymentId: string, body: object = {}) =>
    request(app.getHttpServer())
      .post(`/v1/weddings/${weddingId}/payments/${paymentId}/refund-request`)
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .send(body);

  const payment = (id: string) => db.payment.findUniqueOrThrow({ where: { id } });
  const wedding = (id: string) => db.wedding.findUniqueOrThrow({ where: { id } });

  /**
   * O job de estorno roda no worker: espera a tentativa. Com `failed`, espera
   * também o erro dela, gravado depois da contagem (a intermitência do RN04).
   */
  async function attempted(paymentId: string, attempts = 1, { failed = false } = {}) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const row = await payment(paymentId);
      if (row.refundAttempts >= attempts && (!failed || row.refundLastError !== null)) return row;
      if (Date.now() > deadline) throw new Error(`Sem a tentativa ${attempts} de ${paymentId}.`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const seedExtension = (args: {
    weddingId: string;
    ownerId: string;
    periodStart: string;
    periodEnd: string;
    paidAt?: Date;
  }) => seedPaidExtension({ db, gateway, ...args });

  it('RN02, RN03 e RN07 - desistir da publicação: rascunho no pedido; o estorno confirmado avisa', async () => {
    const { ana, weddingId, paymentId } = await published();

    const billing = await request(app.getHttpServer())
      .get(`/v1/weddings/${weddingId}/billing`)
      .set('Cookie', ana.cookie)
      .expect(200);
    expect(billing.body.payments[0].refundableUntil).toEqual(expect.any(String));

    const response = expectStatus(
      await refund(ana.cookie, weddingId, paymentId, { reason: 'Decidimos adiar o casamento.' }),
      202,
    );
    expect(response.body).toEqual({ status: 'refund_requested', refundsPaymentIds: [paymentId] });
    expect(await wedding(weddingId)).toMatchObject({
      status: 'draft',
      endDate: null,
      paidThrough: null,
    });
    expect((await wedding(weddingId)).publishedAt).not.toBeNull();
    expect(await payment(paymentId)).toMatchObject({
      status: 'refund_requested',
      refundOrigin: 'couple',
      refundRequestedByUserId: ana.userId,
      refundReason: 'Decidimos adiar o casamento.',
    });
    const requestedLog = await db.applicationLog.findMany({
      where: { entityId: paymentId, action: 'payment.refund_requested' },
    });
    expect(requestedLog).toHaveLength(1);
    const paidAmount = (await payment(paymentId)).amountCents;
    expect(requestedLog[0]).toMatchObject({
      actorKind: 'user',
      actorUserId: ana.userId,
      data: expect.objectContaining({ refundOrigin: 'couple', amountCents: paidAmount }),
    });

    await attempted(paymentId);
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund' }), 200);
    const refunded = await payment(paymentId);
    expect(refunded.status).toBe('refunded');
    expect(refunded.refundedAt).not.toBeNull();
    // RN09: o log payment.refunded, com a origem e o valor.
    expect(
      await db.applicationLog.findFirstOrThrow({
        where: { entityId: paymentId, action: 'payment.refunded' },
      }),
    ).toMatchObject({ data: { refundOrigin: 'couple', amountCents: paidAmount } });
    const notice = await db.notification.findFirstOrThrow({
      where: { weddingId, userId: ana.userId, groupKey: `billing:${paymentId}:refund` },
    });
    expect(notice.payload).toEqual([
      expect.objectContaining({ kind: 'refund_completed', paymentId, cardLast4: '4242' }),
    ]);
    const emails = await waitForInbox({ to: ana.email, count: 2 });
    expect(emails.map((email) => email.Subject)).toContain('Reembolso concluído');
  });

  it('decisão 282(1) e Casamento bloqueado RN06 - com o casamento bloqueado, o "Reembolso concluído" ainda chega a quem pagou', async () => {
    const { ana, weddingId, paymentId } = await published();
    expectStatus(await refund(ana.cookie, weddingId, paymentId), 202);
    await attempted(paymentId);
    const support = await signedInUser({ app, name: 'Suporte Kore' });
    await db.wedding.update({
      where: { id: weddingId },
      data: { blockedAt: new Date(), blockedByUserId: support.userId },
    });

    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund' }), 200);

    expect((await payment(paymentId)).status).toBe('refunded');
    const emails = await waitForInbox({ to: ana.email, count: 2 });
    expect(emails.map((email) => email.Subject)).toContain('Reembolso concluído');
  });

  it('RN02 - fora do prazo: REFUND_WINDOW_CLOSED com o último instante, e o GET sem refundableUntil', async () => {
    const { ana, weddingId, paymentId } = await published();
    await db.payment.update({
      where: { id: paymentId },
      data: { paidAt: new Date(Date.now() - 9 * DAY) },
    });
    const response = expectStatus(await refund(ana.cookie, weddingId, paymentId), 409);
    expect(response.body).toMatchObject({
      error: 'REFUND_WINDOW_CLOSED',
      refundableUntil: expect.any(String),
    });
    expect(Date.parse(response.body.refundableUntil as string)).toBeLessThan(Date.now());
    const billing = await request(app.getHttpServer())
      .get(`/v1/weddings/${weddingId}/billing`)
      .set('Cookie', ana.cookie)
      .expect(200);
    expect(billing.body.payments[0].refundableUntil).toBeNull();
    expect((await wedding(weddingId)).status).toBe('published');
  });

  it('RN02 (risco 3) - o prazo segue o fuso do casamento: Manaus termina uma hora depois de São Paulo', async () => {
    const { ana, weddingId, paymentId } = await published();
    // Ontem às 03h30 UTC: 23h30 de anteontem em Manaus, 00h30 de ontem em São Paulo.
    const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
    const paidAt = new Date(`${yesterday}T03:30:00Z`);
    await db.payment.update({ where: { id: paymentId }, data: { paidAt } });
    await db.wedding.update({
      where: { id: weddingId },
      data: { state: 'AM', timezone: 'America/Manaus' },
    });
    const manausDay = new Date(paidAt.getTime() - 4 * 3_600_000).toISOString().slice(0, 10);
    // Fim do 7º dia em Manaus: o dia do pagamento + 8, à meia-noite (UTC−4), menos 1 ms.
    const expected = new Date(Date.parse(`${manausDay}T04:00:00Z`) + 8 * DAY - 1);
    const billing = await request(app.getHttpServer())
      .get(`/v1/weddings/${weddingId}/billing`)
      .set('Cookie', ana.cookie)
      .expect(200);
    expect(billing.body.payments[0].refundableUntil).toBe(expected.toISOString());
  });

  it('RN03 - desistir da publicação leva a extensão paga por cima, cada uma com o seu estorno', async () => {
    const { ana, weddingId, paymentId } = await published();
    const extensionId = await seedExtension({
      weddingId,
      ownerId: ana.userId,
      periodStart: endDate,
      periodEnd: addMonths({ day: endDate, months: 3 }),
    });

    const response = expectStatus(await refund(ana.cookie, weddingId, paymentId), 202);
    expect([...(response.body.refundsPaymentIds as string[])].sort()).toEqual(
      [paymentId, extensionId].sort(),
    );
    expect(await payment(extensionId)).toMatchObject({ status: 'refund_requested' });
    expect(await wedding(weddingId)).toMatchObject({ status: 'draft', endDate: null });
    await attempted(paymentId);
    await attempted(extensionId);
    // N estornos independentes: o da extensão confirma, o da publicação ainda não.
    expectStatus(await devPaymentEvent({ app, paymentId: extensionId, event: 'refund' }), 200);
    expect(await payment(extensionId)).toMatchObject({ status: 'refunded' });
    expect(await payment(paymentId)).toMatchObject({ status: 'refund_requested' });
  });

  it('RN03 (B3-5) - desistir da extensão volta a data e o paidThrough aos anteriores', async () => {
    const { ana, weddingId } = await published();
    const extensionEnd = addMonths({ day: endDate, months: 3 });
    const extensionId = await seedExtension({
      weddingId,
      ownerId: ana.userId,
      periodStart: endDate,
      periodEnd: extensionEnd,
    });
    expectStatus(await refund(ana.cookie, weddingId, extensionId), 202);
    const back = await wedding(weddingId);
    expect(back.status).toBe('published');
    expect(back.endDate).toEqual(day(endDate));
    expect(back.paidThrough).toEqual(day(endDate));
  });

  it('RN03 - só a última extensão: a anterior, e a que tem cortesia depois, recebem REFUND_NOT_LAST_EXTENSION', async () => {
    const { ana, weddingId } = await published();
    const firstEnd = addMonths({ day: endDate, months: 3 });
    const first = await seedExtension({
      weddingId,
      ownerId: ana.userId,
      periodStart: endDate,
      periodEnd: firstEnd,
    });
    const secondEnd = addMonths({ day: firstEnd, months: 1 });
    const second = await seedExtension({
      weddingId,
      ownerId: ana.userId,
      periodStart: firstEnd,
      periodEnd: secondEnd,
    });
    const refused = expectStatus(await refund(ana.cookie, weddingId, first), 409);
    expect(refused.body).toMatchObject({ error: 'REFUND_NOT_LAST_EXTENSION' });

    // Uma cortesia do Admin depois da segunda a torna não-última.
    await db.courtesyExtension.create({
      data: {
        weddingId,
        months: 1,
        reason: 'Cortesia de teste',
        previousEndDate: day(secondEnd),
        newEndDate: day(addMonths({ day: secondEnd, months: 1 })),
        periodStart: day(secondEnd),
        periodEnd: day(addMonths({ day: secondEnd, months: 1 })),
      },
    });
    const courtesy = expectStatus(await refund(ana.cookie, weddingId, second), 409);
    expect(courtesy.body).toMatchObject({ error: 'REFUND_NOT_LAST_EXTENSION' });
  });

  it('RN03 (decisão 345(1)) - o GET …/billing só traz o refundableUntil no que o Desistir aceita: a extensão paga há menos de 7 dias com cortesia depois fica nula, e a publicação segue', async () => {
    const { ana, weddingId, paymentId } = await published();
    const extensionEnd = addMonths({ day: endDate, months: 3 });
    const extensionId = await seedExtension({
      weddingId,
      ownerId: ana.userId,
      periodStart: endDate,
      periodEnd: extensionEnd,
      paidAt: new Date(Date.now() - 2 * DAY),
    });
    const listed = async () => {
      const billing = await request(app.getHttpServer())
        .get(`/v1/weddings/${weddingId}/billing`)
        .set('Cookie', ana.cookie)
        .expect(200);
      const byId = new Map(
        (
          billing.body.payments as {
            id: string;
            refundableUntil: string | null;
            refundEndDate: string | null;
          }[]
        ).map((row) => [row.id, row]),
      );
      return { extension: byId.get(extensionId), publication: byId.get(paymentId) };
    };

    // Antes da cortesia, a extensão é a última e está no prazo.
    const before = await listed();
    expect(before.extension?.refundableUntil).not.toBeNull();
    expect(before.publication?.refundableUntil).not.toBeNull();

    // O Admin concede a cortesia depois da extensão.
    const courtesyEnd = addMonths({ day: extensionEnd, months: 1 });
    await db.courtesyExtension.create({
      data: {
        weddingId,
        months: 1,
        reason: 'Cortesia de teste',
        previousEndDate: day(extensionEnd),
        newEndDate: day(courtesyEnd),
        periodStart: day(extensionEnd),
        periodEnd: day(courtesyEnd),
      },
    });
    const after = await listed();
    expect(after.extension).toMatchObject({ refundableUntil: null, refundEndDate: null });
    expect(after.publication?.refundableUntil).toBe(before.publication?.refundableUntil);

    // O mesmo recorte do Desistir: a extensão recusa.
    const refused = expectStatus(await refund(ana.cookie, weddingId, extensionId), 409);
    expect(refused.body).toMatchObject({ error: 'REFUND_NOT_LAST_EXTENSION' });
  });

  it('RN03 - desistir da publicação cancela o Pix de extensão em aberto', async () => {
    const { ana, weddingId, paymentId } = await published();
    const pix = expectStatus(
      await payForExtension({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate: addMonths({ day: endDate, months: 1 }),
        method: 'pix',
      }),
      201,
    );
    const pendingId = pix.body.paymentId as string;
    expect((await payment(pendingId)).status).toBe('pending');

    expectStatus(await refund(ana.cookie, weddingId, paymentId), 202);
    const canceled = await (async () => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const row = await payment(pendingId);
        if (row.status !== 'pending' || Date.now() > deadline) return row;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    })();
    expect(canceled.status).toBe('canceled');
  });

  it('RN03 (B3-3) - o refund_failed cita os pagamentos do mesmo pedido: a extensão estornou, a publicação desistiu', async () => {
    const { ana, weddingId, paymentId } = await published();
    const extensionId = await seedExtension({
      weddingId,
      ownerId: ana.userId,
      periodStart: endDate,
      periodEnd: addMonths({ day: endDate, months: 3 }),
    });
    expectStatus(await refund(ana.cookie, weddingId, paymentId), 202);
    await attempted(paymentId);
    await attempted(extensionId);
    expectStatus(await devPaymentEvent({ app, paymentId: extensionId, event: 'refund' }), 200);
    const process = worker.get(ProcessRefund);
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund-failed' }), 200);
    for (let attempt = 2; attempt <= 4; attempt++) {
      await process.execute({ paymentId, now: new Date() });
      expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund-failed' }), 200);
    }
    expect(await process.execute({ paymentId, now: new Date() })).toBe('given_up');
    const alert = await db.alert.findFirstOrThrow({
      where: { type: 'refund_failed', entityId: paymentId, status: 'open' },
    });
    const codes = [(await payment(paymentId)).shortCode, (await payment(extensionId)).shortCode];
    expect([...(alert.data as { sameRequest: string[] }).sameRequest].sort()).toEqual(codes.sort());
    const queue = app.get<Queue>(getQueueToken(PAYMENT_REFUNDS_QUEUE));
    for (const attempt of [2, 3, 4])
      await (await queue.getJob(`refund-${paymentId}-${attempt}`))?.remove();
  });

  it('RN02 - o fim do 7º dia no pedido, pela função, no fuso do casamento: o último instante aceita, o seguinte recusa; 23h30 em Manaus (00h30 em São Paulo) aceita', async () => {
    const { ana, weddingId, paymentId } = await published();
    // A função recebe o instante do pedido: cada caso numa transação desfeita.
    const ask = async ({ paidAt, requestedAt }: { paidAt: string; requestedAt: string }) => {
      let result = '';
      await db
        .$transaction(async (tx) => {
          await tx.payment.update({ where: { id: paymentId }, data: { paidAt: new Date(paidAt) } });
          await tx.$queryRaw`SELECT set_config('app.user_id', ${ana.userId}, true)`;
          const [row] = await tx.$queryRaw<{ result: string }[]>`
            SELECT result FROM apply_payment_refund(${weddingId}::uuid, ${paymentId}::uuid, NULL,
              ${new Date(requestedAt)}::timestamptz, ${uuidV7()}::uuid, 'couple'::refund_origin,
              ${ana.userId}::uuid, true)`;
          result = row.result;
          throw new Error('desfaz');
        })
        .catch((error: Error) => {
          if (error.message !== 'desfaz') throw error;
        });
      return result;
    };
    // Pago em 10/08 às 15h de São Paulo: vale até 17/08 às 23h59.
    const paidSp = '2026-08-10T18:00:00Z';
    expect(await ask({ paidAt: paidSp, requestedAt: '2026-08-18T02:00:00Z' })).toBe('requested');
    expect(await ask({ paidAt: paidSp, requestedAt: '2026-08-18T02:59:59.999Z' })).toBe(
      'requested',
    );
    expect(await ask({ paidAt: paidSp, requestedAt: '2026-08-18T03:00:00Z' })).toBe(
      'window_closed',
    );
    // Em Manaus (UTC−4): pago em 10/08 às 15h, o pedido de 17/08 às 23h30 de lá.
    await db.wedding.update({
      where: { id: weddingId },
      data: { state: 'AM', timezone: 'America/Manaus' },
    });
    const paidAm = '2026-08-10T19:00:00Z';
    expect(await ask({ paidAt: paidAm, requestedAt: '2026-08-18T03:30:00Z' })).toBe('requested');
    expect(await ask({ paidAt: paidAm, requestedAt: '2026-08-18T04:00:00Z' })).toBe(
      'window_closed',
    );
    expect((await wedding(weddingId)).status).toBe('published');
  });

  it('RN03 (B3-5) - a extensão desistida volta à menor entre a data atual e a anterior; com a cortesia antes, volta ao fim da cortesia', async () => {
    const { ana, weddingId } = await published();
    const extensionEnd = addMonths({ day: endDate, months: 3 });
    const extensionId = await seedExtension({
      weddingId,
      ownerId: ana.userId,
      periodStart: endDate,
      periodEnd: extensionEnd,
    });
    // O casal antecipou a data de saída do ar depois de pagar a extensão.
    const earlier = addMonths({ day: endDate, months: -1 });
    await db.wedding.update({ where: { id: weddingId }, data: { endDate: day(earlier) } });
    expectStatus(await refund(ana.cookie, weddingId, extensionId), 202);
    expect(await wedding(weddingId)).toMatchObject({
      endDate: day(earlier),
      paidThrough: day(endDate),
    });

    // A cortesia até o fim dela e a extensão por cima: desistir volta ao fim da cortesia.
    const other = await published();
    const courtesyEnd = addMonths({ day: endDate, months: 1 });
    await db.courtesyExtension.create({
      data: {
        weddingId: other.weddingId,
        months: 1,
        reason: 'Cortesia de teste',
        previousEndDate: day(endDate),
        newEndDate: day(courtesyEnd),
        periodStart: day(endDate),
        periodEnd: day(courtesyEnd),
      },
    });
    await db.wedding.update({
      where: { id: other.weddingId },
      data: { endDate: day(courtesyEnd), paidThrough: day(courtesyEnd) },
    });
    const onTop = await seedExtension({
      weddingId: other.weddingId,
      ownerId: other.ana.userId,
      periodStart: courtesyEnd,
      periodEnd: addMonths({ day: courtesyEnd, months: 3 }),
    });
    expectStatus(await refund(other.ana.cookie, other.weddingId, onTop), 202);
    expect((await wedding(other.weddingId)).endDate).toEqual(day(courtesyEnd));
  });

  it('RN03 (decisão 327(2)) - o GET …/billing traz a data de volta da extensão desistível: a da cortesia, a antecipada, e nula fora do prazo, na publicação e depois do pedido', async () => {
    const { ana, weddingId, paymentId } = await published();
    const courtesyEnd = addMonths({ day: endDate, months: 1 });
    await db.courtesyExtension.create({
      data: {
        weddingId,
        months: 1,
        reason: 'Cortesia de teste',
        previousEndDate: day(endDate),
        newEndDate: day(courtesyEnd),
        periodStart: day(endDate),
        periodEnd: day(courtesyEnd),
      },
    });
    await db.wedding.update({
      where: { id: weddingId },
      data: { endDate: day(courtesyEnd), paidThrough: day(courtesyEnd) },
    });
    const extensionId = await seedExtension({
      weddingId,
      ownerId: ana.userId,
      periodStart: courtesyEnd,
      periodEnd: addMonths({ day: courtesyEnd, months: 3 }),
    });
    const listed = async () => {
      const billing = await request(app.getHttpServer())
        .get(`/v1/weddings/${weddingId}/billing`)
        .set('Cookie', ana.cookie)
        .expect(200);
      const byId = new Map(
        (billing.body.payments as { id: string; refundEndDate: string | null }[]).map((row) => [
          row.id,
          row.refundEndDate,
        ]),
      );
      return { extension: byId.get(extensionId), publication: byId.get(paymentId) };
    };

    // Com a cortesia antes, volta ao fim da cortesia; a publicação não tem data de volta.
    expect(await listed()).toEqual({ extension: courtesyEnd, publication: null });

    // Fora do prazo de 7 dias (RN02): nula.
    await db.payment.update({
      where: { id: extensionId },
      data: { paidAt: new Date(Date.now() - 9 * DAY) },
    });
    expect((await listed()).extension).toBeNull();
    await db.payment.update({ where: { id: extensionId }, data: { paidAt: new Date() } });

    // O casal antecipou depois de pagar: a menor, a data atual.
    const earlier = addMonths({ day: endDate, months: -1 });
    await db.wedding.update({ where: { id: weddingId }, data: { endDate: day(earlier) } });
    expect((await listed()).extension).toBe(earlier);

    // O pedido leva a endDate à data mostrada, e a extensão deixa de ser desistível.
    expectStatus(await refund(ana.cookie, weddingId, extensionId), 202);
    expect((await wedding(weddingId)).endDate).toEqual(day(earlier));
    expect((await listed()).extension).toBeNull();
  });

  it('RN06 (decisão 273(8)) - a contestação perdida com o estorno já pedido abre o dispute_lost', async () => {
    const { ana, weddingId, paymentId } = await published();
    expectStatus(await refund(ana.cookie, weddingId, paymentId), 202);
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'dispute-lost' }), 200);
    expect(await payment(paymentId)).toMatchObject({ status: 'refunded' });
    expect(
      await db.alert.findFirstOrThrow({
        where: { type: 'dispute_lost', entityId: paymentId, status: 'open' },
      }),
    ).toMatchObject({ weddingId });
  });

  it('RN04 - dois donos pedem juntos: um segue, o outro REFUND_ALREADY_REQUESTED, e o gateway recebe um estorno só', async () => {
    const { ana, marcos, weddingId, paymentId } = await published();
    const [first, second] = await Promise.all([
      refund(ana.cookie, weddingId, paymentId),
      refund(marcos.cookie, weddingId, paymentId),
    ]);
    expect([first.status, second.status].sort()).toEqual([202, 409]);
    expect((first.status === 409 ? first : second).body).toMatchObject({
      error: 'REFUND_ALREADY_REQUESTED',
    });
    await attempted(paymentId);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await payment(paymentId)).refundAttempts).toBe(1);
  });

  it('RN05 (B3-1 e B3-2) - o estorno recusado na 1ª chamada e nas 3 tentativas fica em refund_requested, com o alerta', async () => {
    const { ana, weddingId, paymentId } = await published();
    expectStatus(await refund(ana.cookie, weddingId, paymentId), 202);
    await attempted(paymentId);
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund-failed' }), 200);
    expect(await payment(paymentId)).toMatchObject({
      status: 'refund_requested',
      refundLastError: 'refund_refused',
      refundFailedAt: null,
    });

    // As tentativas de 1 h, 6 h e 24 h, pelo caso de uso do worker (relógio injetado).
    const process = worker.get(ProcessRefund);
    for (const attempt of [2, 3, 4]) {
      expect(await process.execute({ paymentId, now: new Date() })).toBe('requested');
      expect((await payment(paymentId)).refundAttempts).toBe(attempt);
      expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund-failed' }), 200);
    }
    const failed = await payment(paymentId);
    expect(failed.status).toBe('refund_requested');
    expect(failed.refundFailedAt).not.toBeNull();
    expect(await process.execute({ paymentId, now: new Date() })).toBe('given_up');
    const alert = await db.alert.findFirstOrThrow({
      where: { type: 'refund_failed', entityId: paymentId, status: 'open' },
    });
    expect(alert.data).toMatchObject({ attempts: 4, error: 'refund_refused' });
    expect(
      await db.applicationLog.count({
        where: { entityId: paymentId, action: 'payment.refund_failed' },
      }),
    ).toBe(4);

    // RN05 (decisão 275): o Tentar o estorno de novo do Admin zera a contagem e
    // recomeça a série. As tentativas acima foram à mão; os jobs atrasados da
    // série antiga, que na vida real já rodaram, saem da fila.
    const queue = app.get<Queue>(getQueueToken(PAYMENT_REFUNDS_QUEUE));
    for (const attempt of [2, 3, 4])
      await (await queue.getJob(`refund-${paymentId}-${attempt}`))?.remove();
    const admin = await staffUser({ app, role: 'admin' });
    // Com folga: o relógio da máquina (WSL) já voltou 66 ms entre a leitura e o job.
    // Os jobs da série antiga saíram acima; o que se confere é que estes são novos.
    const retriedAt = Date.now() - 5_000;
    await request(app.getHttpServer())
      .post(`/v1/admin/payments/${paymentId}/refund/retry`)
      .set('Cookie', admin.cookie)
      .set('Origin', ORIGIN)
      .send({ reason: 'O Asaas voltou.' })
      .expect(202);
    await attempted(paymentId, 1);
    expect((await payment(paymentId)).refundAttempts).toBe(1);
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund-failed' }), 200);
    expect(await payment(paymentId)).toMatchObject({
      refundAttempts: 1,
      refundFailedAt: null,
      refundLastError: 'refund_refused',
    });
    // A falha da 1ª tentativa da série nova agenda a 2ª em 1 h (RN05), não desiste.
    const next = await queue.getJob(`refund-${paymentId}-2`);
    expect(next).toBeDefined();
    expect(next!.timestamp).toBeGreaterThanOrEqual(retriedAt);
    expect(next!.delay).toBe(60 * 60_000);
    await next!.remove();
    // A 2ª tentativa da série nova (a que o job de 1 h faria): falhando, a 3ª em 6 h.
    expect(await process.execute({ paymentId, now: new Date() })).toBe('requested');
    expect((await payment(paymentId)).refundAttempts).toBe(2);
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund-failed' }), 200);
    const third = await queue.getJob(`refund-${paymentId}-3`);
    expect(third!.timestamp).toBeGreaterThanOrEqual(retriedAt);
    expect(third!.delay).toBe(6 * 60 * 60_000);
    await third!.remove();
    expect((await payment(paymentId)).refundFailedAt).toBeNull();
  });

  it('RN04 - a chamada sem resposta: a tentativa seguinte consulta antes e aplica o estorno que o gateway já fez', async () => {
    const { ana, weddingId, paymentId } = await published();
    // A falha programada só desta cobrança (as suítes em paralelo não a consomem).
    await gateway.failNextCalls({ count: 1, scope: paymentId });
    expectStatus(await refund(ana.cookie, weddingId, paymentId), 202);
    const first = await attempted(paymentId, 1, { failed: true });
    expect(first.refundLastError).toBe('gateway_unavailable');

    const charge = await gateway.chargeByReference({ externalReference: paymentId });
    await gateway.updateCharge({ id: charge!.id, status: 'refunded' });
    expect(await worker.get(ProcessRefund).execute({ paymentId, now: new Date() })).toBe(
      'already_refunded',
    );
    expect(await payment(paymentId)).toMatchObject({ status: 'refunded', refundAttempts: 2 });
  });

  it('RN08 - o 2º reembolso de publicação do casamento abre o repeated_refund', async () => {
    const { ana, weddingId, paymentId } = await published();
    expectStatus(await refund(ana.cookie, weddingId, paymentId), 202);
    await attempted(paymentId);
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund' }), 200);

    const again = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    expectStatus(await refund(ana.cookie, weddingId, again.paymentId), 202);
    expect(
      await db.alert.count({
        where: { type: 'repeated_refund', entityId: again.paymentId, status: 'open' },
      }),
    ).toBe(1);
  });

  it('Publicar e pagar RN08 - o pago sem destino vira estorno automático e avisa quando conclui', async () => {
    const { ana, weddingId } = await published();
    // Um pagamento cancelado (o Pix trocado) que o gateway confirma depois.
    const customerId = await gateway.createCustomer({ name: 'Ana', taxIdLast4: '4725' });
    const applied = await db.payment.findFirstOrThrow({ where: { weddingId } });
    const orphanId = randomUUID();
    await db.payment.create({
      data: {
        ...applied,
        id: orphanId,
        externalReference: orphanId,
        idempotencyKey: randomUUID(),
        status: 'canceled',
        shortCode: undefined,
        gatewayPaymentId: null,
        paidAt: null,
        appliedAt: null,
        gatewayChargedCents: null,
        gatewayFeeCents: null,
        netCents: null,
        canceledAt: new Date(),
        createdAt: undefined,
        updatedAt: undefined,
      },
    });
    await gateway.createCharge({
      externalReference: orphanId,
      customerId,
      method: 'card',
      amountCents: applied.amountCents,
      installments: applied.installments,
      status: 'canceled',
      pixCopyPaste: null,
      dueAt: null,
      cardLast4: null,
      failureReason: null,
    });

    expectStatus(await devPaymentEvent({ app, paymentId: orphanId, event: 'confirm' }), 200);
    expect(await payment(orphanId)).toMatchObject({
      status: 'refund_requested',
      refundOrigin: 'automatic',
      appliedAt: null,
    });
    await attempted(orphanId);
    expectStatus(await devPaymentEvent({ app, paymentId: orphanId, event: 'refund' }), 200);
    expect(await payment(orphanId)).toMatchObject({ status: 'refunded' });
    expect(
      await db.notification.count({
        where: { weddingId, userId: ana.userId, groupKey: `billing:${orphanId}:refund` },
      }),
    ).toBe(1);
    expect((await wedding(weddingId)).status).toBe('published');

    // RN08 (decisão 275): o estorno automático não é reembolso de publicação;
    // a desistência seguinte é a 1ª e não abre o repeated_refund.
    expectStatus(await refund(ana.cookie, weddingId, applied.id), 202);
    expect(await db.alert.count({ where: { type: 'repeated_refund', weddingId } })).toBe(0);
  });

  it('RN02 a RN04 (isolamento) - o pagamento de outro casamento da mesma dona, pela URL de um rascunho: 404, e o outro fica intocado', async () => {
    const { ana, weddingId: weddingA, paymentId } = await published();
    const { weddingId: weddingB } = await seedWedding({ db, ownerId: ana.userId });

    const response = expectStatus(await refund(ana.cookie, weddingB, paymentId), 404);
    expect(response.body).toMatchObject({ error: 'PAYMENT_NOT_FOUND' });
    expect(await wedding(weddingA)).toMatchObject({ status: 'published' });
    expect(await payment(paymentId)).toMatchObject({ status: 'paid', refundOrigin: null });
  });

  it('RN02 - recusas: colaboradora, pendente, contestado, bloqueado e pagamento de outro casamento', async () => {
    const { ana, juliana, weddingId, paymentId } = await published();
    const other = await published();

    const collaborator = expectStatus(await refund(juliana.cookie, weddingId, paymentId), 403);
    expect(collaborator.body).toMatchObject({ error: 'ACTION_NOT_ALLOWED' });
    const foreign = expectStatus(await refund(ana.cookie, weddingId, other.paymentId), 404);
    expect(foreign.body).toMatchObject({ error: 'PAYMENT_NOT_FOUND' });
    const invalid = expectStatus(await refund(ana.cookie, weddingId, 'x'), 400);
    expect(invalid.body.errors).toEqual([expect.objectContaining({ path: 'paymentId' })]);
    expectStatus(await refund(ana.cookie, weddingId, paymentId, { reason: null }), 400);

    await db.payment.update({
      where: { id: paymentId },
      data: { status: 'disputed', disputedAt: new Date() },
    });
    const disputed = expectStatus(await refund(ana.cookie, weddingId, paymentId), 409);
    expect(disputed.body).toMatchObject({ error: 'PAYMENT_DISPUTED' });

    await db.payment.update({ where: { id: paymentId }, data: { status: 'paid' } });
    await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
    const blocked = expectStatus(await refund(ana.cookie, weddingId, paymentId), 403);
    expect(blocked.body).toMatchObject({ error: 'WEDDING_BLOCKED' });
    await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: null } });

    // Pago e não aplicado (o sem destino) não tem Desistir.
    await db.payment.update({ where: { id: paymentId }, data: { appliedAt: null } });
    const notPaid = expectStatus(await refund(ana.cookie, weddingId, paymentId), 409);
    expect(notPaid.body).toMatchObject({ error: 'PAYMENT_NOT_PAID' });
  });
});
