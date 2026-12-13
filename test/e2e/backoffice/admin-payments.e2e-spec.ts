import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomInt, randomUUID } from 'node:crypto';
import request from 'supertest';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import {
  devPaymentEvent,
  expectStatus,
  payForExtension,
  payForPublication,
  publishByPayment,
} from '../support/factories/payments';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';
import { writeBetweenReads } from '../support/harness/write-between-reads';
import { markAccountDeleted } from '../support/factories/deleted-accounts';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
const DAY_MS = 86_400_000;
const day = (value: string) => new Date(`${value}T00:00:00Z`);
const plus = (value: string, days: number) =>
  new Date(day(value).getTime() + days * DAY_MS).toISOString().slice(0, 10);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error('A condição não chegou a tempo.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * A Cobrança do Backoffice (Backoffice - cobrança RN01 a RN07 e RN11): lista,
 * detalhe, aba do casamento, Reembolsar, cortesia, CSV e as ações dos alertas.
 */
describe('Backoffice: Cobrança (Backoffice - cobrança RN02 a RN07 e RN11; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 2 });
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
  const post = (cookie: string, path: string, body: Record<string, unknown> = {}) =>
    http().post(`/v1/admin${path}`).set('Cookie', cookie).set('Origin', ORIGIN).send(body);
  const get = (cookie: string, path: string, query: Record<string, string> = {}) =>
    http().get(`/v1/admin${path}`).query(query).set('Cookie', cookie);

  /** Ana publicou e pagou há `paidDaysAgo` dias (fora do prazo de 7 dias do casal). */
  async function paid({ paidDaysAgo = 20 }: { paidDaysAgo?: number } = {}) {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({ where: { id: weddingId }, data: { eventDate: day(eventDate) } });
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    await db.payment.update({
      where: { id: paymentId },
      data: { paidAt: new Date(Date.now() - paidDaysAgo * DAY_MS) },
    });
    return { ana, weddingId, paymentId };
  }

  /** Como o `paid`, pelo Pix (o prazo de estorno do gateway de 90 dias é do Pix). */
  async function paidByPix({ paidDaysAgo }: { paidDaysAgo: number }) {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({ where: { id: weddingId }, data: { eventDate: day(eventDate) } });
    const created = expectStatus(
      await payForPublication({ app, cookie: ana.cookie, weddingId, endDate, method: 'pix' }),
      201,
    );
    const paymentId = created.body.paymentId as string;
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'confirm' }), 200);
    await db.payment.update({
      where: { id: paymentId },
      data: { paidAt: new Date(Date.now() - paidDaysAgo * DAY_MS) },
    });
    return { weddingId, paymentId };
  }

  it.each(['casamento e pagamentos', 'lista e reembolso'])(
    'RN04 - a extensão confirmada no meio da aba Cobrança: a data e os pagamentos são do mesmo instante (%s)',
    async (point) => {
      const admin = await staffUser({ app, role: 'admin' });
      const { ana, weddingId } = await paid();
      const created = expectStatus(
        await payForExtension({
          app,
          cookie: ana.cookie,
          weddingId,
          endDate: addMonths({ day: endDate, months: 2 }),
          method: 'card',
        }),
        201,
      );
      const paymentId = created.body.paymentId as string;
      const read = async () =>
        (await get(admin.cookie, `/weddings/${weddingId}`, { tab: 'billing' }).expect(200)).body
          .billing as unknown;

      const before = await read();
      const during = await writeBetweenReads({
        // Entre o casamento e os pagamentos; ou entre a lista e o que o Reembolsar olha.
        before:
          point === 'lista e reembolso'
            ? /^(?!.*"event_date").*"timezone".*"weddings"/s
            : /"payments"/,
        write: async () =>
          expectStatus(await devPaymentEvent({ app, paymentId, event: 'confirm' }), 200),
        read,
      });
      expect(during).toEqual(before);
      expect(await read()).not.toEqual(before);
    },
  );

  it('RN04 - a extensão confirmada no meio do detalhe do pagamento: o pagamento e o Reembolsar são do mesmo instante', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { ana, weddingId } = await paid();
    const created = expectStatus(
      await payForExtension({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate: addMonths({ day: endDate, months: 2 }),
        method: 'card',
      }),
      201,
    );
    const paymentId = created.body.paymentId as string;
    const read = async () =>
      (await get(admin.cookie, `/payments/${paymentId}`).expect(200)).body as unknown;

    const before = await read();
    const during = await writeBetweenReads({
      before: /"timezone".*"weddings"/s,
      write: async () =>
        expectStatus(await devPaymentEvent({ app, paymentId, event: 'confirm' }), 200),
      read,
    });
    expect(during).toEqual(before);
    expect(await read()).not.toEqual(before);
  });

  it('RN03 - o pagamento confirmado no meio da lista: o total e as linhas são do mesmo instante', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({ where: { id: weddingId }, data: { eventDate: day(eventDate) } });
    const created = expectStatus(
      await payForPublication({ app, cookie: ana.cookie, weddingId, endDate }),
      201,
    );
    const paymentId = created.body.paymentId as string;
    // Um instante só deste caso, pela criação: ao confirmar, a data passa a ser a do pagamento
    // (RN03), e ele sai do período. A lista inteira mudaria com outra suíte ao lado.
    const createdAt = new Date(Date.UTC(2001, 0, 1) + randomInt(10 * 365 * 86_400) * 1000);
    await db.payment.update({ where: { id: paymentId }, data: { createdAt } });
    const period = { from: createdAt.toISOString(), to: createdAt.toISOString() };
    const read = async () =>
      (await get(admin.cookie, '/payments', period).expect(200)).body as { total: number };

    const before = await read();
    expect(before).toMatchObject({ total: 1, items: [{ id: paymentId }] });
    const during = await writeBetweenReads({
      before: /SELECT id FROM payments WHERE/,
      write: async () =>
        expectStatus(await devPaymentEvent({ app, paymentId, event: 'confirm' }), 200),
      read,
    });
    expect(during).toEqual(before);
    expect(await read()).toMatchObject({ total: 0, items: [] });
  });

  it('RN05 - o Admin reembolsa a qualquer momento: integral, o site volta a rascunho, o motivo no log e o estorno pelo job', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support' });
    const { weddingId, paymentId } = await paid();
    expect(
      (await post(support.cookie, `/payments/${paymentId}/refund`).expect(403)).body.error,
    ).toBe('ACTION_NOT_ALLOWED');

    const response = await post(admin.cookie, `/payments/${paymentId}/refund`, {
      reason: 'Casal pediu pelo suporte.',
    }).expect(202);
    // Cartão: o prazo do gateway não está confirmado, então não passa (decisão 259(2)).
    expect(response.body).toEqual({
      status: 'refund_requested',
      refundsPaymentIds: [paymentId],
      pastGatewayWindow: false,
    });
    expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({
      refundOrigin: 'admin',
      refundRequestedByUserId: admin.userId,
      refundReason: null,
    });
    expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status).toBe('draft');
    const log = await db.applicationLog.findFirstOrThrow({
      where: { action: 'payment.refund_requested', entityId: paymentId },
    });
    expect(log).toMatchObject({
      actorUserId: admin.userId,
      data: expect.objectContaining({ refundOrigin: 'admin', reason: 'Casal pediu pelo suporte.' }),
    });
    // O gateway local confirma o estorno pelo evento (Pagamentos e arrependimento RN04).
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund' }), 200);
    const detail = await get(admin.cookie, `/payments/${paymentId}`).expect(200);
    expect(detail.body).toMatchObject({
      id: paymentId,
      code: expect.stringMatching(/^P-\d{4,}$/),
      status: 'refunded',
      payerTaxIdLast4: '4725',
      refund: { origin: 'admin', reason: 'Casal pediu pelo suporte.' },
    });
    expect((await post(admin.cookie, `/payments/${paymentId}/refund`).expect(409)).body.error).toBe(
      'REFUND_ALREADY_REQUESTED',
    );
  });

  it('RN03 e RN02 - a lista: a linha com os campos, os filtros de status, tipo, forma e período; o suporte recebe 403', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support' });
    const { paymentId, weddingId } = await paid();
    // O período é pela data do pagamento, que o `paid` põe 20 dias atrás.
    const { paidAt } = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const since = new Date(paidAt!.getTime() - 1000).toISOString();
    const until = new Date(paidAt!.getTime() + 1000).toISOString();
    const pages = async (query: Record<string, string>) => {
      const items: Record<string, unknown>[] = [];
      for (let page = 1; page <= 20; page++) {
        const body = (
          await get(admin.cookie, '/payments', { ...query, page: String(page) }).expect(200)
        ).body as { items: Record<string, unknown>[]; pageSize: number };
        items.push(...body.items);
        if (body.items.length < body.pageSize) break;
      }
      return items;
    };
    const period = { from: since, to: until };
    const [row] = (
      await pages({ ...period, status: 'paid', kind: 'publication', method: 'card' })
    ).filter((item) => item.id === paymentId);
    const stored = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(row).toEqual({
      id: paymentId,
      code: `P-${String(stored.shortCode).padStart(4, '0')}`,
      weddingId,
      coupleNames: expect.any(String),
      kind: 'publication',
      amountCents: stored.amountCents,
      method: 'card',
      status: 'paid',
      applied: true,
      refundOrigin: null,
      installments: stored.installments,
      monthsCovered: stored.monthsCovered,
      createdAt: stored.createdAt.toISOString(),
      paidAt: stored.paidAt!.toISOString(),
    });
    const filters: Record<string, string>[] = [
      { method: 'pix' },
      { kind: 'extension' },
      { status: 'refunded' },
    ];
    for (const filter of filters)
      expect((await pages({ ...period, ...filter })).map((item) => item.id)).not.toContain(
        paymentId,
      );
    // Fora do período, pelo pagamento: nem o dia da criação (hoje) o traz.
    expect(
      (await pages({ from: new Date(stored.createdAt.getTime() - 1000).toISOString() })).map(
        (item) => item.id,
      ),
    ).not.toContain(paymentId);
    expect((await get(support.cookie, '/payments').expect(403)).body.error).toBe(
      'ACTION_NOT_ALLOWED',
    );
  });

  it('RN03 (decisões 318(4) e 338(22)) - o filtro Cancelado traz o pagamento cancelado, e os outros status não', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const since = new Date(Date.now() - 1000).toISOString();
    // O Pix de extensão aberto que a cortesia cancela (B10-5): um cancelado de verdade.
    const { ana, weddingId } = await paid();
    const pix = await payForExtension({
      app,
      cookie: ana.cookie,
      weddingId,
      endDate: addMonths({ day: endDate, months: 3 }),
      method: 'pix',
    });
    expectStatus(pix, 201);
    const paymentId = pix.body.paymentId as string;
    await post(admin.cookie, `/weddings/${weddingId}/courtesy`, {
      months: 1,
      reason: 'Compensação do bloqueio.',
    }).expect(200);
    await until(
      () => db.payment.findUniqueOrThrow({ where: { id: paymentId } }),
      (payment) => payment.status === 'canceled',
    );
    const period = { from: since, to: new Date(Date.now() + 1000).toISOString() };
    const ids = async (status: string) => {
      const items: { id: string; status: string }[] = [];
      for (let page = 1; page <= 20; page++) {
        const body = (
          await get(admin.cookie, '/payments', { ...period, status, page: String(page) }).expect(
            200,
          )
        ).body as { items: { id: string; status: string }[]; pageSize: number };
        items.push(...body.items);
        if (body.items.length < body.pageSize) break;
      }
      return items;
    };
    const canceled = await ids('canceled');
    expect(canceled.find((item) => item.id === paymentId)).toMatchObject({ status: 'canceled' });
    expect(canceled.every((item) => item.status === 'canceled')).toBe(true);
    expect((await ids('paid')).map((item) => item.id)).not.toContain(paymentId);
    expect(
      (await get(admin.cookie, '/payments', { status: 'cancelled' }).expect(400)).body.error,
    ).toBeDefined();
  });

  it('RN04 - o detalhe: a taxa, o líquido, os juros, a comissão com o percentual, o indicador, o id do gateway, o prazo da contestação e as tentativas do estorno; a aba Cobrança com a comissão', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const seeded = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: day(eventDate), referrerId: referrer.id, referralSource: 'referral_link' },
    });
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    await db.payment.update({
      where: { id: paymentId },
      data: {
        gatewayFeeCents: 1234,
        netCents: 1000,
        refundAttempts: 2,
        refundLastError: 'refused',
      },
    });
    const stored = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const commission = await db.commission.findUniqueOrThrow({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
    });

    const detail = (await get(admin.cookie, `/payments/${paymentId}`).expect(200)).body;
    expect(detail).toMatchObject({
      installmentInterestCents: stored.installmentInterestCents,
      gatewayFeeCents: 1234,
      netCents: 1000,
      gatewayPaymentId: stored.gatewayPaymentId,
      appliedAt: stored.appliedAt!.toISOString(),
      referrer: { id: referrer.id, name: expect.any(String), accountDeleted: false },
      commission: {
        amountCents: commission.amountCents,
        ratePercent: commission.ratePercent,
        status: 'pending',
      },
      refund: { attempts: 2, lastError: 'refused' },
      dispute: { disputedAt: null, deadline: null },
    });
    await db.payment.update({
      where: { id: paymentId },
      data: { status: 'disputed', disputedAt: new Date(), disputeDeadline: day(eventDate) },
    });
    expect((await get(admin.cookie, `/payments/${paymentId}`).expect(200)).body.dispute).toEqual({
      disputedAt: expect.any(String),
      deadline: eventDate,
    });

    const tab = await get(admin.cookie, `/weddings/${weddingId}`, { tab: 'billing' }).expect(200);
    const line = (tab.body.billing.payments as { id: string; commission: unknown }[]).find(
      (item) => item.id === paymentId,
    );
    expect(line?.commission).toEqual({
      amountCents: commission.amountCents,
      status: 'pending',
      referrerName: expect.any(String),
      parts: expect.objectContaining({
        total: 1,
        received: 1,
        pendingCents: commission.amountCents,
      }),
      referrerNameAccountDeleted: false,
    });

    const { userId } = await db.referrer.findUniqueOrThrow({ where: { id: referrer.id } });
    await markAccountDeleted({ db, userId });
    const gone = (await get(admin.cookie, `/payments/${paymentId}`).expect(200)).body;
    expect(gone.referrer).toMatchObject({ accountDeleted: true });
    const billing = await get(admin.cookie, `/weddings/${weddingId}`, { tab: 'billing' });
    expect(billing.body.billing.payments[0].commission).toMatchObject({
      referrerNameAccountDeleted: true,
    });
    const general = await get(admin.cookie, `/weddings/${weddingId}`).expect(200);
    expect(general.body.general.referrer).toMatchObject({ accountDeleted: true });
  });

  it('RN07 - o CSV traz a linha de estorno com os valores negativos e sem a taxa, e a coluna aplicado', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { paymentId } = await paid({ paidDaysAgo: 1 });
    await db.payment.update({ where: { id: paymentId }, data: { gatewayFeeCents: 500 } });
    await post(admin.cookie, `/payments/${paymentId}/refund`).expect(202);
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund' }), 200);
    const stored = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const code = `P-${String(stored.shortCode).padStart(4, '0')}`;
    const csv = async (from: Date, to: Date) => {
      const response = await get(admin.cookie, '/payments/export', {
        from: from.toISOString(),
        to: to.toISOString(),
      }).expect(200);
      return (response.text ?? Buffer.from(response.body as Buffer).toString('utf8'))
        .split('\r\n')
        .filter((line) => line.split(',')[1] === code);
    };
    const reais = (cents: number) => (cents / 100).toFixed(2);
    const without = stored.amountCents - stored.installmentInterestCents;
    const both = await csv(new Date(Date.now() - 2 * DAY_MS), new Date(Date.now() + 60_000));
    expect(both.map((line) => line.split(',')[0]).sort()).toEqual(['estorno', 'pagamento']);
    const refundLine = both.find((line) => line.startsWith('estorno,'))!.split(',');
    // valor_sem_juros, juros, taxa_gateway, liquido, …, aplicado
    expect(refundLine.slice(6, 10)).toEqual([
      reais(-without),
      reais(-stored.installmentInterestCents),
      '',
      reais(-stored.amountCents),
    ]);
    expect(refundLine[13]).toBe('sim');
    // Só o estorno cai num período depois do pagamento.
    const onlyRefund = await csv(
      new Date(stored.paidAt!.getTime() + 1),
      new Date(Date.now() + 60_000),
    );
    expect(onlyRefund.map((line) => line.split(',')[0])).toEqual(['estorno']);
  });

  it('RN11 - o comprovante maior que o limite ou de outro tipo é 400 pela rota', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const failed = await paid();
    await db.payment.update({
      where: { id: failed.paymentId },
      data: {
        status: 'refund_requested',
        refundOrigin: 'couple',
        refundRequestedAt: new Date(),
        refundFailedAt: new Date(),
      },
    });
    const upload = (body: Record<string, unknown>) =>
      post(admin.cookie, `/payments/${failed.paymentId}/refund/receipt-upload`, body);
    await upload({ contentType: 'application/pdf', sizeBytes: 12 * 1024 * 1024 }).expect(400);
    await upload({ contentType: 'image/gif', sizeBytes: 100 }).expect(400);
    await upload({ contentType: 'application/pdf', sizeBytes: 100 }).expect(201);
  });

  it('RN05 (decisão 316(11)(e)) - o detalhe avisa antes: Pix pago há mais de 90 dias passa do prazo do gateway; o cartão, não', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const card = await paid({ paidDaysAgo: 120 });
    expect(
      (await get(admin.cookie, `/payments/${card.paymentId}`).expect(200)).body.pastGatewayWindow,
    ).toBe(false);

    const pix = await paidByPix({ paidDaysAgo: 91 });
    expect(
      (await get(admin.cookie, `/payments/${pix.paymentId}`).expect(200)).body.pastGatewayWindow,
    ).toBe(true);
    // A resposta do Reembolsar traz o mesmo booleano (decisão 259(2)).
    const refunded = await post(admin.cookie, `/payments/${pix.paymentId}/refund`, {
      reason: 'Casal pediu pelo suporte.',
    }).expect(202);
    expect(refunded.body.pastGatewayWindow).toBe(true);

    const recent = await paidByPix({ paidDaysAgo: 89 });
    expect(
      (await get(admin.cookie, `/payments/${recent.paymentId}`).expect(200)).body.pastGatewayWindow,
    ).toBe(false);
  });

  it('RN05 - em contestação, o Reembolsar é recusado', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { paymentId } = await paid();
    await db.payment.update({
      where: { id: paymentId },
      data: { status: 'disputed', disputedAt: new Date(), disputeDeadline: day(eventDate) },
    });
    expect((await post(admin.cookie, `/payments/${paymentId}/refund`).expect(409)).body.error).toBe(
      'PAYMENT_DISPUTED',
    );
  });

  it('RN06 - Estender como cortesia: a nova data e o paidThrough, sem Payment nem comissão, o aviso ao casal e o log', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { weddingId } = await paid();
    const newEnd = addMonths({ day: endDate, months: 3 });
    expect(
      (
        await post(admin.cookie, `/weddings/${weddingId}/courtesy`, {
          months: 3,
          reason: 'Compensação do bloqueio.',
        }).expect(200)
      ).body,
    ).toEqual({ previousEndDate: endDate, newEndDate: newEnd, canceledPaymentId: null });
    expect(await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).toMatchObject({
      endDate: day(newEnd),
      paidThrough: day(newEnd),
    });
    expect(
      await db.courtesyExtension.count({ where: { weddingId, adminUserId: admin.userId } }),
    ).toBe(1);
    expect(await db.payment.count({ where: { weddingId } })).toBe(1);
    const [notice] = await db.notification.findMany({
      where: { weddingId, type: 'billing', groupKey: `billing:courtesy:${newEnd}` },
    });
    expect(notice.payload).toEqual([
      expect.objectContaining({ kind: 'courtesy', endDate: newEnd }),
    ]);
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'wedding.courtesy_extended', weddingId },
    });

    // Até 12 meses depois do casamento (decisão 39).
    expect(
      (
        await post(admin.cookie, `/weddings/${weddingId}/courtesy`, {
          months: 12,
          reason: 'Passa do limite.',
        }).expect(422)
      ).body.error,
    ).toBe('END_DATE_OUT_OF_RANGE');

    // A aba Cobrança do casamento: os pagamentos com a comissão e a cortesia.
    const billing = await get(admin.cookie, `/weddings/${weddingId}`, { tab: 'billing' }).expect(
      200,
    );
    expect(billing.body.billing.courtesies).toEqual([
      expect.objectContaining({ months: 3, newEndDate: newEnd }),
    ]);
    expect(billing.body.billing.payments).toHaveLength(1);
    const support = await staffUser({ app, role: 'support' });
    await get(support.cookie, `/weddings/${weddingId}`, { tab: 'billing' }).expect(403);
  });

  for (const state of ['grace', 'expired'] as const)
    it(`RN05 - o Reembolsar da publicação em ${state === 'grace' ? 'carência' : 'expirado'} volta a rascunho sem o ciclo, e o casal publica de novo`, async () => {
      const admin = await staffUser({ app, role: 'admin' });
      const { ana, weddingId, paymentId } = await paid({ paidDaysAgo: 90 });
      const event = plus(today, -60);
      const end = state === 'grace' ? plus(today, -2) : plus(today, -30);
      await db.wedding.update({
        where: { id: weddingId },
        data: {
          status: state,
          eventDate: day(event),
          endDate: day(end),
          paidThrough: day(end),
          graceUntil: day(plus(end, 7)),
          ...(state === 'expired'
            ? {
                expiredAt: day(plus(end, 8)),
                purgeAt: day(addMonths({ day: plus(end, 8), months: 6 })),
              }
            : {}),
        },
      });
      await post(admin.cookie, `/payments/${paymentId}/refund`, {
        reason: 'Casal pediu depois do prazo.',
      }).expect(202);
      expect(await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).toMatchObject({
        status: 'draft',
        endDate: null,
        graceUntil: null,
        expiredAt: null,
        purgeAt: null,
        purgeNoticeSentAt: null,
      });
      expectStatus(await devPaymentEvent({ app, paymentId, event: 'refund' }), 200);
      const again = await payForPublication({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate: addMonths({ day: today, months: 3 }),
      });
      expectStatus(again, 201);
      expectStatus(
        await devPaymentEvent({ app, paymentId: again.body.paymentId as string, event: 'confirm' }),
        200,
      );
      expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status).toBe(
        'published',
      );
    });

  it('RN06 (B10-5) - a cortesia cancela o Pix de extensão aberto', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { ana, weddingId } = await paid();
    const pix = await payForExtension({
      app,
      cookie: ana.cookie,
      weddingId,
      endDate: addMonths({ day: endDate, months: 3 }),
      method: 'pix',
    });
    expectStatus(pix, 201);
    const pendingId = pix.body.paymentId as string;
    expect((await db.payment.findUniqueOrThrow({ where: { id: pendingId } })).status).toBe(
      'pending',
    );
    const response = await post(admin.cookie, `/weddings/${weddingId}/courtesy`, {
      months: 1,
      reason: 'Compensação do bloqueio.',
    }).expect(200);
    expect(response.body.canceledPaymentId).toBe(pendingId);
    await until(
      () => db.payment.findUniqueOrThrow({ where: { id: pendingId } }),
      (payment) => payment.status === 'canceled',
    );
  });

  it('RN02 e RN07 (DoD) - o pagamento não aplicado: applied false na lista, no detalhe e na aba Cobrança, e "nao" no CSV', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const orphan = await paid({ paidDaysAgo: 1 });
    // Pago sem destino (Publicar e pagar RN08): o casamento não ganhou o ciclo.
    await db.wedding.update({
      where: { id: orphan.weddingId },
      data: { status: 'draft', endDate: null, paidThrough: null, publicationSource: null },
    });
    await db.commission.deleteMany({ where: { paymentId: orphan.paymentId } });
    const stored = await db.payment.update({
      where: { id: orphan.paymentId },
      data: { appliedAt: null },
    });
    const code = `P-${String(stored.shortCode).padStart(4, '0')}`;

    const list = await get(admin.cookie, '/payments', {
      status: 'paid',
      from: new Date(stored.paidAt!.getTime() - 1000).toISOString(),
      to: new Date(stored.paidAt!.getTime() + 1000).toISOString(),
    }).expect(200);
    const row = (list.body.items as { id: string }[]).find((item) => item.id === stored.id);
    expect(row).toMatchObject({ code, status: 'paid', applied: false });

    const detail = (await get(admin.cookie, `/payments/${stored.id}`).expect(200)).body;
    expect(detail).toMatchObject({ applied: false, appliedAt: null, commission: null });

    const tab = await get(admin.cookie, `/weddings/${orphan.weddingId}`, {
      tab: 'billing',
    }).expect(200);
    expect(
      (tab.body.billing.payments as { id: string }[]).find((item) => item.id === stored.id),
    ).toMatchObject({ code, status: 'paid', applied: false, commission: null });

    const response = await get(admin.cookie, '/payments/export', {
      from: new Date(Date.now() - 2 * DAY_MS).toISOString(),
      to: new Date(Date.now() + 60_000).toISOString(),
    }).expect(200);
    const lines = (response.text ?? Buffer.from(response.body as Buffer).toString('utf8'))
      .split('\r\n')
      .filter((line) => line.split(',')[1] === code);
    expect(lines).toHaveLength(1);
    // …, status, aplicado
    expect(lines[0].split(',').slice(0, 1)).toEqual(['pagamento']);
    expect(lines[0].split(',')[12]).toBe('paid');
    expect(lines[0].split(',')[13]).toBe('nao');
  });

  /** Um maio sem pagamento: o banco de teste guarda os das rodadas anteriores. */
  async function emptyMay() {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const year = 2100 + randomInt(700);
      const start = new Date(`${year}-05-01T00:00:00-03:00`);
      const next = new Date(`${year}-06-01T00:00:00-03:00`);
      const range = { gte: start, lt: next };
      const used = await db.payment.count({
        where: { OR: [{ paidAt: range }, { paidAt: null, createdAt: range }] },
      });
      if (used === 0) return { start, next };
    }
    throw new Error('nenhum maio vazio em 50 sorteios: apague os pagamentos do banco de teste');
  }

  /**
   * Um mês só do caso, num ano distante (o kore_test é compartilhado), com as
   * bordas em Brasília; e cópias canceladas de um pagamento, com as datas dadas.
   */
  async function ownMonth() {
    const { start, next } = await emptyMay();
    const { paymentId } = await paid();
    const base = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const copy = async (dates: { createdAt: Date; paidAt: Date | null }) => {
      const id = randomUUID();
      await db.payment.create({
        data: {
          ...base,
          ...dates,
          id,
          externalReference: id,
          idempotencyKey: randomUUID(),
          status: 'canceled',
          shortCode: undefined,
          gatewayPaymentId: null,
          appliedAt: null,
          installments: 3,
        },
      });
      return id;
    };
    return { start, next, copy, monthsCovered: base.monthsCovered };
  }
  type Listed = { id: string; installments: number; monthsCovered: number };
  const listMonth = async (cookie: string, start: Date, next: Date, page = 1) =>
    (
      await get(cookie, '/payments', {
        from: start.toISOString(),
        to: new Date(next.getTime() - 1).toISOString(),
        page: String(page),
      }).expect(200)
    ).body as { items: Listed[]; total: number };

  it('RN03 (decisão 419) - o mês é o do pagamento, ou o da criação sem pagamento, com as bordas em Brasília, e a ordem é pela mesma data', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { start, next, copy, monthsCovered } = await ownMonth();
    const before = new Date(start.getTime() - 10 * DAY_MS);
    const after = new Date(next.getTime() + 10 * DAY_MS);
    const inside = (days: number) => new Date(start.getTime() + days * DAY_MS);

    const paidHere = await copy({ createdAt: before, paidAt: inside(20) });
    const paidLater = await copy({ createdAt: inside(25), paidAt: after });
    const pending = await copy({ createdAt: inside(10), paidAt: null });
    const first = await copy({ createdAt: before, paidAt: start });
    const last = await copy({ createdAt: before, paidAt: new Date(next.getTime() - 1) });
    const tooEarly = await copy({ createdAt: inside(1), paidAt: new Date(start.getTime() - 1) });
    const tooLate = await copy({ createdAt: next, paidAt: null });

    const month = await listMonth(admin.cookie, start, next);
    expect(month.items.map((item) => item.id)).toEqual([last, paidHere, pending, first]);
    expect(month.total).toBe(4);
    expect(month.items[0]).toMatchObject({ installments: 3, monthsCovered });
    for (const id of [paidLater, tooEarly, tooLate])
      expect(month.items.map((item) => item.id)).not.toContain(id);
  });

  // Prova que as páginas não repetem nem pulam, não que a ordem pelo id vem da
  // consulta: sem o `id DESC`, o índice da data efetiva devolve a mesma ordem.
  it('RN03 (decisão 419) - na mesma data o id desempata, e as páginas não repetem nem pulam', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { start, next, copy } = await ownMonth();
    const sameDate = new Date(start.getTime() + DAY_MS);
    const created: string[] = [];
    // Metade paga e metade só criada, todas na mesma data.
    for (let index = 0; index < 53; index++)
      created.push(
        await copy(
          index % 2
            ? { createdAt: sameDate, paidAt: null }
            : { createdAt: start, paidAt: sameDate },
        ),
      );

    const one = await listMonth(admin.cookie, start, next, 1);
    const two = await listMonth(admin.cookie, start, next, 2);

    expect([one.total, one.items.length, two.items.length]).toEqual([53, 50, 3]);
    expect([...one.items, ...two.items].map((item) => item.id)).toEqual(
      [...created].sort().reverse(),
    );
    expect((await listMonth(admin.cookie, start, next, 3)).items).toEqual([]);
  });

  it('RN07 - o CSV do período: o pagamento, o código e o log da exportação', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { paymentId } = await paid({ paidDaysAgo: 1 });
    const { shortCode } = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const from = new Date(Date.now() - 2 * DAY_MS).toISOString();
    const to = new Date().toISOString();
    const response = await get(admin.cookie, '/payments/export', { from, to }).expect(200);
    expect(response.headers['content-type']).toMatch(/^text\/csv/);
    const text = response.text ?? Buffer.from(response.body as Buffer).toString('utf8');
    expect(text).toContain(`P-${String(shortCode).padStart(4, '0')}`);
    expect(text).not.toContain('529.982.247-25');
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'payments.exported', actorUserId: admin.userId },
    });
  });

  it('RN11 (decisão 275) - Reembolsar o valor recebido menor: só o pagamento não aplicado, sem mexer no casamento, e fecha o alerta', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const mismatch = await paid();
    await db.wedding.update({
      where: { id: mismatch.weddingId },
      data: { status: 'draft', endDate: null, paidThrough: null, publicationSource: null },
    });
    await db.commission.deleteMany({ where: { paymentId: mismatch.paymentId } });
    await db.payment.update({ where: { id: mismatch.paymentId }, data: { appliedAt: null } });
    // Sem o alerta, o pago e não aplicado segue recusado.
    expect(
      (await post(admin.cookie, `/payments/${mismatch.paymentId}/refund`).expect(409)).body.error,
    ).toBe('PAYMENT_NOT_PAID');
    await db.alert.create({
      data: {
        type: 'gateway_amount_mismatch',
        weddingId: mismatch.weddingId,
        entityType: 'payment',
        entityId: mismatch.paymentId,
        data: { chargedCents: 30000 },
      },
    });
    // Decisão 420(1) e (3): o detalhe traz o recebido, e a prévia é só dele.
    const shown = (await get(admin.cookie, `/payments/${mismatch.paymentId}`).expect(200)).body;
    expect(shown).toMatchObject({
      mismatch: { receivedCents: 30000 },
      refundBlock: null,
      refundPreview: {
        totalCents: 30000,
        items: [expect.objectContaining({ amountCents: 30000 })],
        commissions: [],
        endDateAfter: null,
      },
    });
    const before = await db.wedding.findUniqueOrThrow({ where: { id: mismatch.weddingId } });

    const response = await post(admin.cookie, `/payments/${mismatch.paymentId}/refund`, {
      reason: 'O casal pagou a menos; devolver.',
    }).expect(202);
    expect(response.body).toMatchObject({
      status: 'refund_requested',
      refundsPaymentIds: [mismatch.paymentId],
    });
    expect(await db.payment.findUniqueOrThrow({ where: { id: mismatch.paymentId } })).toMatchObject(
      { status: 'refund_requested', refundOrigin: 'admin', appliedAt: null },
    );
    expect(await db.wedding.findUniqueOrThrow({ where: { id: mismatch.weddingId } })).toEqual(
      before,
    );
    expect(
      await db.alert.findFirstOrThrow({
        where: { type: 'gateway_amount_mismatch', entityId: mismatch.paymentId },
      }),
    ).toMatchObject({ status: 'resolved', resolvedByUserId: admin.userId });
    expect(
      await db.alert.count({ where: { type: 'repeated_refund', weddingId: mismatch.weddingId } }),
    ).toBe(0);
    // O estorno segue pelo job, como qualquer reembolso (RN05).
    expectStatus(
      await devPaymentEvent({ app, paymentId: mismatch.paymentId, event: 'refund' }),
      200,
    );
    expect((await db.payment.findUniqueOrThrow({ where: { id: mismatch.paymentId } })).status).toBe(
      'refunded',
    );
  });

  it('RN11 (decisão 275) - o Reembolsar do valor menor não aplicado não cancela o Pix de extensão do ciclo que segue', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { ana, weddingId, paymentId } = await paid();
    const pix = expectStatus(
      await payForExtension({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate: addMonths({ day: endDate, months: 3 }),
        method: 'pix',
      }),
      201,
    );
    const pendingId = pix.body.paymentId as string;
    // O pagamento de publicação pedido não está aplicado (o valor menor); o
    // casamento segue publicado pelo ciclo dele. Montado à mão: o caminho real
    // seria um 2º pagamento de publicação, e a regra do store é a mesma.
    await db.commission.deleteMany({ where: { paymentId } });
    await db.payment.update({ where: { id: paymentId }, data: { appliedAt: null } });
    await db.alert.create({
      data: {
        type: 'gateway_amount_mismatch',
        weddingId,
        entityType: 'payment',
        entityId: paymentId,
        data: { chargedCents: 30000 },
      },
    });

    await post(admin.cookie, `/payments/${paymentId}/refund`, {
      reason: 'O casal pagou a menos; devolver.',
    }).expect(202);

    // O cancelamento sairia depois do commit, por job: espera a fila andar.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect((await db.payment.findUniqueOrThrow({ where: { id: pendingId } })).status).toBe(
      'pending',
    );
    expect(
      await db.applicationLog.count({
        where: { entityId: pendingId, action: { startsWith: 'payment.cancel' } },
      }),
    ).toBe(0);
  });

  it('RN11 (decisão 275) - o Reembolsar do pagamento aplicado com valor maior também fecha o gateway_amount_mismatch', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const over = await paid();
    await db.alert.create({
      data: {
        type: 'gateway_amount_mismatch',
        weddingId: over.weddingId,
        entityType: 'payment',
        entityId: over.paymentId,
        data: { applied: true },
      },
    });
    // Decisão 420(3): no aplicado não há o que aplicar; o mismatch fica nulo.
    const { amountCents } = await db.payment.findUniqueOrThrow({ where: { id: over.paymentId } });
    expect((await get(admin.cookie, `/payments/${over.paymentId}`).expect(200)).body).toMatchObject(
      { mismatch: null, refundBlock: null, refundPreview: { totalCents: amountCents } },
    );
    await post(admin.cookie, `/payments/${over.paymentId}/refund`).expect(202);
    expect(
      await db.alert.count({
        where: { type: 'gateway_amount_mismatch', entityId: over.paymentId, status: 'open' },
      }),
    ).toBe(0);
  });

  it('RN11 - Aplicar mesmo assim, Tentar o estorno de novo e Registrar reembolso feito por fora', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    // O valor menor no gateway: pago e não aplicado, com o alerta.
    const mismatch = await paid();
    await db.wedding.update({
      where: { id: mismatch.weddingId },
      data: { status: 'draft', endDate: null, paidThrough: null, publicationSource: null },
    });
    await db.commission.deleteMany({ where: { paymentId: mismatch.paymentId } });
    await db.payment.update({ where: { id: mismatch.paymentId }, data: { appliedAt: null } });
    // Sem o alerta aberto, 409 PAYMENT_NOT_MISMATCHED (Contrato de API).
    expect(
      (
        await post(admin.cookie, `/payments/${mismatch.paymentId}/apply`, {
          reason: 'Sem alerta nenhum aberto.',
        }).expect(409)
      ).body.error,
    ).toBe('PAYMENT_NOT_MISMATCHED');
    await db.alert.create({
      data: {
        type: 'gateway_amount_mismatch',
        weddingId: mismatch.weddingId,
        entityType: 'payment',
        entityId: mismatch.paymentId,
        data: {},
      },
    });
    await post(admin.cookie, `/payments/${mismatch.paymentId}/apply`, {
      reason: 'Diferença de centavos.',
    }).expect(200);
    expect((await db.wedding.findUniqueOrThrow({ where: { id: mismatch.weddingId } })).status).toBe(
      'published',
    );
    expect(
      (await db.payment.findUniqueOrThrow({ where: { id: mismatch.paymentId } })).appliedByAdminAt,
    ).toEqual(expect.any(Date));
    expect(
      await db.alert.count({
        where: { entityId: mismatch.paymentId, status: 'open', type: 'gateway_amount_mismatch' },
      }),
    ).toBe(0);
    expect(
      (
        await post(admin.cookie, `/payments/${mismatch.paymentId}/apply`, {
          reason: 'De novo, por engano.',
        }).expect(409)
      ).body.error,
    ).toBe('PAYMENT_NOT_MISMATCHED');

    // O estorno que falhou: Tentar de novo tira a desistência e chama o job.
    const failed = await paid();
    await db.payment.update({
      where: { id: failed.paymentId },
      data: {
        status: 'refund_requested',
        refundOrigin: 'couple',
        refundRequestedAt: new Date(),
        refundAttempts: 4,
        refundLastError: 'refused',
        refundFailedAt: new Date(),
      },
    });
    await post(admin.cookie, `/payments/${failed.paymentId}/refund/retry`, {
      reason: 'O Asaas voltou.',
    }).expect(202);
    // Pagamentos RN05 (decisão 275): zera a contagem; o job faz a tentativa 1 da série nova.
    const retried = await until(
      () => db.payment.findUniqueOrThrow({ where: { id: failed.paymentId } }),
      (row) => row.refundAttempts === 1,
    );
    expect(retried).toMatchObject({ refundFailedAt: null, status: 'refund_requested' });
    // Já sem a falha: 409 REFUND_NOT_FAILED.
    expect(
      (
        await post(admin.cookie, `/payments/${failed.paymentId}/refund/retry`, {
          reason: 'De novo, por engano.',
        }).expect(409)
      ).body.error,
    ).toBe('REFUND_NOT_FAILED');
    expect(
      (
        await db.applicationLog.findFirstOrThrow({
          where: { action: 'payment.refund_retried', entityId: failed.paymentId },
        })
      ).data,
    ).toEqual({ reason: 'O Asaas voltou.', previousAttempts: 4 });

    // Reembolso feito por fora: refunded, origem manual, com o comprovante, sem gateway.
    const outside = await paid();
    await db.payment.update({
      where: { id: outside.paymentId },
      data: {
        status: 'refund_requested',
        refundOrigin: 'couple',
        refundRequestedAt: new Date(),
        refundFailedAt: new Date(),
      },
    });
    // Decisão 262: com o estorno do gateway ainda correndo, 409 REFUND_NOT_FAILED.
    const running = await paid();
    await db.payment.update({
      where: { id: running.paymentId },
      data: { status: 'refund_requested', refundOrigin: 'couple', refundRequestedAt: new Date() },
    });
    const early = [
      [
        'refund/manual',
        {
          reason: 'Pix devolvido pelo banco.',
          receipt: `refund-receipts/${running.paymentId}/${'a'.repeat(32)}.pdf`,
        },
      ],
      ['refund/receipt-upload', { contentType: 'application/pdf', sizeBytes: 100 }],
    ] as const;
    for (const [path, body] of early)
      expect(
        (await post(admin.cookie, `/payments/${running.paymentId}/${path}`, body).expect(409)).body
          .error,
      ).toBe('REFUND_NOT_FAILED');
    // O comprovante sobe pela URL pré-assinada (decisão 259(1)); sem ele, 422.
    expect(
      (
        await post(admin.cookie, `/payments/${outside.paymentId}/refund/manual`, {
          reason: 'Pix devolvido pelo banco.',
          receipt: `refund-receipts/${randomUUID()}/x.pdf`,
        }).expect(422)
      ).body.error,
    ).toBe('REFUND_RECEIPT_MISSING');
    const pdf = Buffer.from('%PDF-1.4 comprovante');
    const upload = await post(
      admin.cookie,
      `/payments/${outside.paymentId}/refund/receipt-upload`,
      {
        contentType: 'application/pdf',
        sizeBytes: pdf.length,
      },
    ).expect(201);
    expect(upload.body.receiptKey).toMatch(new RegExp(`^refund-receipts/${outside.paymentId}/`));
    const put = await fetch(upload.body.url as string, {
      method: 'PUT',
      body: new Uint8Array(pdf),
      headers: { 'Content-Type': 'application/pdf' },
    });
    expect(put.status).toBe(200);
    await post(admin.cookie, `/payments/${outside.paymentId}/refund/manual`, {
      reason: 'Pix devolvido pelo banco.',
      receipt: upload.body.receiptKey,
    }).expect(200);
    // Só o Admin lê o comprovante, pela API.
    const file = await get(admin.cookie, `/payments/${outside.paymentId}/refund/receipt`)
      .buffer(true)
      .expect(200);
    expect(file.headers['content-type']).toMatch(/^application\/pdf/);
    expect(Buffer.from(file.body as Buffer).toString()).toBe(pdf.toString());
    const support = await staffUser({ app, role: 'support' });
    await get(support.cookie, `/payments/${outside.paymentId}/refund/receipt`).expect(403);
    expect(await db.payment.findUniqueOrThrow({ where: { id: outside.paymentId } })).toMatchObject({
      status: 'refunded',
      refundOrigin: 'manual',
      refundedOutsideGateway: true,
      refundReceiptKey: upload.body.receiptKey,
    });
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'payment.refund_recorded_manually', entityId: outside.paymentId },
    });
  });
});
