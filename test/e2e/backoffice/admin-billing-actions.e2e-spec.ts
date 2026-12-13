import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import {
  GatewayUnavailableError,
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { LocalGatewayStore } from '@/modules/billing/infrastructure/backoffice/local-gateway/local-gateway.store';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { publishByPayment, seedPaidExtension } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
const day = (value: string) => new Date(`${value}T00:00:00Z`);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error('A condição não chegou a tempo.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

interface BillingTab {
  payments: {
    id: string;
    installments: number;
    installmentCents: number;
    monthsCovered: number;
    refundable: boolean;
    refundBlock: { reason: string; date: string | null } | null;
  }[];
  courtesy: { options: { months: number; newEndDate: string }[]; maxEndDate: string } | null;
}

/**
 * A aba Cobrança do casamento, a cortesia e o Tentar o estorno de novo
 * (Backoffice - cobrança RN06 e RN11; decisão 420(2) e (4) a (7)).
 */
describe('Backoffice: ações da Cobrança (decisão 420; banco real)', () => {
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

  afterEach(() => jest.restoreAllMocks());

  const http = () => request(app.getHttpServer());
  const post = (cookie: string, path: string, body: Record<string, unknown> = {}) =>
    http().post(`/v1/admin${path}`).set('Cookie', cookie).set('Origin', ORIGIN).send(body);
  const tab = async (cookie: string, weddingId: string) =>
    (
      await http()
        .get(`/v1/admin/weddings/${weddingId}`)
        .query({ tab: 'billing' })
        .set('Cookie', cookie)
        .expect(200)
    ).body.billing as BillingTab;
  // A instância é a da API; a do worker é outra.
  const gateway = () => app.get<PaymentGateway>(PAYMENT_GATEWAY);

  async function published({
    referrerId,
    installments,
  }: { referrerId?: string; installments?: number } = {}) {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        eventDate: day(eventDate),
        ...(referrerId ? { referrerId, referralSource: 'referral_link' as const } : {}),
      },
    });
    const { paymentId } = await publishByPayment({
      app,
      cookie: ana.cookie,
      weddingId,
      endDate,
      installments,
    });
    return { ana, weddingId, paymentId };
  }

  /** O reembolso pedido cuja série de tentativas desistiu (o `refund_failed`). */
  async function failedRefund({ referrerId }: { referrerId?: string } = {}) {
    const base = await published({ referrerId });
    await db.payment.update({
      where: { id: base.paymentId },
      data: {
        status: 'refund_requested',
        refundOrigin: 'couple',
        refundRequestedAt: new Date(),
        refundAttempts: 4,
        refundLastError: 'refused',
        refundFailedAt: new Date(),
      },
    });
    const payment = await db.payment.findUniqueOrThrow({ where: { id: base.paymentId } });
    return { ...base, gatewayPaymentId: payment.gatewayPaymentId! };
  }

  it('RN06 e RN11 (decisões 420(2) e (6)) - a linha da aba: parcelas, meses, o botão e o motivo, como no detalhe', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const base = await published({ installments: 2 });
    const secondEnd = addMonths({ day: endDate, months: 3 });
    const extension = (periodStart: string, periodEnd: string) =>
      seedPaidExtension({
        db,
        gateway: app.get(LocalGatewayStore),
        weddingId: base.weddingId,
        ownerId: base.ana.userId,
        periodStart,
        periodEnd,
      });
    const first = await extension(endDate, secondEnd);
    await extension(secondEnd, addMonths({ day: secondEnd, months: 3 }));

    const { payments } = await tab(admin.cookie, base.weddingId);
    expect(payments).toHaveLength(3);
    for (const line of payments) {
      const stored = await db.payment.findUniqueOrThrow({ where: { id: line.id } });
      const detail = (
        await http().get(`/v1/admin/payments/${line.id}`).set('Cookie', admin.cookie).expect(200)
      ).body;
      expect(line).toMatchObject({
        installments: stored.installments,
        installmentCents: Math.floor(stored.amountCents / stored.installments),
        monthsCovered: stored.monthsCovered,
        refundable: detail.refundPreview !== null,
        refundBlock: detail.refundBlock,
      });
    }
    expect(payments.find((line) => line.id === first)).toMatchObject({
      refundable: false,
      refundBlock: { reason: 'not_last_extension', date: null },
    });
    expect(payments.find((line) => line.id === base.paymentId)).toMatchObject({
      installments: 2,
      refundable: true,
      refundBlock: null,
    });
  });

  it('RN06 (decisão 420(7)) - a cortesia: as opções da aba são as que a rota aceita, até o limite; fora dos 4 status, nulo', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { weddingId } = await published();
    const { courtesy } = await tab(admin.cookie, weddingId);
    expect(courtesy!.maxEndDate).toBe(addMonths({ day: eventDate, months: 12 }));
    const last = courtesy!.options.at(-1)!;
    expect(last.newEndDate <= courtesy!.maxEndDate).toBe(true);
    expect(last.months).toBeLessThan(12);
    const extend = (months: number) =>
      post(admin.cookie, `/weddings/${weddingId}/courtesy`, {
        months,
        reason: 'Compensação do bloqueio.',
      });
    await extend(last.months + 1).expect(422);
    expect((await extend(last.months).expect(200)).body.newEndDate).toBe(last.newEndDate);

    await db.wedding.update({
      where: { id: weddingId },
      data: { status: 'draft', endDate: null, paidThrough: null, publicationSource: null },
    });
    expect((await tab(admin.cookie, weddingId)).courtesy).toBeNull();
  });

  it('RN11 (decisões 420(4) e (5)) - Tentar o estorno de novo com o estorno já feito no gateway: refunded na resposta, sem pedir outro, sem motivo', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const seeded = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
    const failed = await failedRefund({ referrerId: referrer.id });
    await app
      .get(LocalGatewayStore)
      .updateCharge({ id: failed.gatewayPaymentId, status: 'refunded' });
    const refund = jest.spyOn(gateway(), 'refundCharge');

    const response = await post(admin.cookie, `/payments/${failed.paymentId}/refund/retry`).expect(
      202,
    );
    expect(response.body).toEqual({ status: 'refunded' });
    expect(await db.payment.findUniqueOrThrow({ where: { id: failed.paymentId } })).toMatchObject({
      status: 'refunded',
      refundFailedAt: null,
      refundedAt: expect.any(Date),
    });
    expect(
      (
        await db.commission.findUniqueOrThrow({
          where: {
            paymentId_installmentNumber: { paymentId: failed.paymentId, installmentNumber: 1 },
          },
        })
      ).status,
    ).toBe('reversed');
    expect(
      (
        await db.applicationLog.findFirstOrThrow({
          where: { action: 'payment.refund_retried', entityId: failed.paymentId },
        })
      ).data,
    ).toEqual({ previousAttempts: 4 });
    expect(refund).not.toHaveBeenCalled();
    expect(
      (await post(admin.cookie, `/payments/${failed.paymentId}/refund/retry`).expect(409)).body
        .error,
    ).toBe('REFUND_NOT_FAILED');
  });

  it('RN11 (decisão 420(5)) - sem resposta do gateway na consulta, segue pela fila com refund_retried', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const failed = await failedRefund();
    jest.spyOn(gateway(), 'getCharge').mockRejectedValueOnce(new GatewayUnavailableError());
    expect(
      (await post(admin.cookie, `/payments/${failed.paymentId}/refund/retry`).expect(202)).body,
    ).toEqual({ status: 'refund_retried' });
    const retried = await until(
      () => db.payment.findUniqueOrThrow({ where: { id: failed.paymentId } }),
      (row) => row.refundAttempts === 1,
    );
    expect(retried.refundFailedAt).toBeNull();
  });

  it('RN11 (decisão 420(5)) - dois Tentar de novo ao mesmo tempo: um segue, o outro é recusado, e nasce uma só série', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const failed = await failedRefund();
    // A consulta só responde com as duas lá: as duas passam pela 1ª conferência,
    // e quem recusa é a 2ª transação.
    const waiting: (() => void)[] = [];
    jest.spyOn(gateway(), 'getCharge').mockImplementation(
      () =>
        new Promise((resolve) => {
          waiting.push(() => resolve(null));
          if (waiting.length === 2) for (const answer of waiting) answer();
        }),
    );
    const retry = () => post(admin.cookie, `/payments/${failed.paymentId}/refund/retry`);
    const statuses = (await Promise.all([retry(), retry()])).map((r) => r.status);
    expect(waiting).toHaveLength(2);
    expect(statuses.sort()).toEqual([202, 409]);
    expect(
      await db.applicationLog.count({
        where: { action: 'payment.refund_retried', entityId: failed.paymentId },
      }),
    ).toBe(1);
  });
});
