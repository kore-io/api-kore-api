import { INestApplication } from '@nestjs/common';
import { SyncPaymentWithGateway } from '@/modules/billing/application/payments/sync-payment.use-case';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import type { PaymentInstallment } from '@/modules/billing/domain/payments/payment-installments';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { PrismaService } from '@/shared/database/prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { devPaymentEvent, expectStatus, payForPublication } from '../support/factories/payments';
import { seedWedding } from '../support/factories/weddings';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';

const DAY = 86_400_000;

describe('As parcelas do pagamento e a entrada de cada uma (decisões 521(2) e 524(1); banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 4 });
  const endDate = addMonths({ day: eventDate, months: 3 });

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  async function created({
    method = 'card',
    installments = 3,
  }: { method?: 'card' | 'pix'; installments?: number } = {}) {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: new Date(`${eventDate}T00:00:00Z`) },
    });
    const response = expectStatus(
      await payForPublication({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate,
        method,
        installments: method === 'pix' ? 1 : installments,
      }),
      201,
    );
    return response.body.paymentId as string;
  }

  const emit = async (paymentId: string, event: string, body: object = {}) =>
    expectStatus(await devPaymentEvent({ app, paymentId, event, body }), 200);
  const rows = (paymentId: string) =>
    db.paymentInstallment.findMany({ where: { paymentId }, orderBy: { number: 'asc' } });
  const received = async (paymentId: string) =>
    (await rows(paymentId)).filter(({ receivedAt }) => receivedAt).map(({ number }) => number);

  it('cartão em 3x: ao confirmar, três previsões a cada 32 dias e nenhuma entrada', async () => {
    const paymentId = await created();
    await emit(paymentId, 'confirm');
    const installments = await rows(paymentId);
    expect(installments.map(({ number }) => number)).toEqual([1, 2, 3]);
    expect(installments.every(({ receivedAt }) => receivedAt === null)).toBe(true);
    const [first, second, third] = installments.map(({ expectedAt }) => expectedAt.getTime());
    expect([second - first, third - second]).toEqual([32 * DAY, 32 * DAY]);
  });

  it('Pix: a parcela única entra com o pagamento', async () => {
    const paymentId = await created({ method: 'pix' });
    await emit(paymentId, 'confirm');
    const payment = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(await rows(paymentId)).toEqual([
      expect.objectContaining({ number: 1, receivedAt: payment.paidAt }),
    ]);
  });

  it('a entrada é gravada uma vez: repetida e fora de ordem, não muda a data nem as outras', async () => {
    const paymentId = await created();
    await emit(paymentId, 'confirm');
    await emit(paymentId, 'installment-received', { installment: 2, repeat: 3 });
    const before = await rows(paymentId);
    expect(await received(paymentId)).toEqual([2]);
    await emit(paymentId, 'installment-received', { installment: 2 });
    await emit(paymentId, 'installment-received');
    const after = await rows(paymentId);
    expect(await received(paymentId)).toEqual([1, 2]);
    expect(after[1].receivedAt).toEqual(before[1].receivedAt);
  });

  // A consulta é a fonte, e pode vir diferente: o gateway local sempre repete o que já disse.
  const syncWith = async (
    paymentId: string,
    change: (row: PaymentInstallment) => Partial<PaymentInstallment>,
  ) => {
    const charge = await app
      .get<PaymentGateway>(PAYMENT_GATEWAY)
      .getCharge({ externalReference: paymentId });
    await app.get(SyncPaymentWithGateway).execute({
      paymentId,
      charge: {
        ...charge!,
        installments: charge!.installments.map((row) => ({ ...row, ...change(row) })),
      },
      now: new Date(),
    });
  };

  it.each([
    ['outra data de entrada', (at: Date) => ({ receivedAt: new Date(at.getTime() - DAY) })],
    [
      'nenhuma entrada e outra previsão',
      (_: Date, expected: Date) => ({
        receivedAt: null,
        expectedAt: new Date(expected.getTime() + 7 * DAY),
      }),
    ],
  ])('524(1) - a entrada é gravada uma vez: a consulta com %s não muda a linha', async (_, to) => {
    const paymentId = await created();
    await emit(paymentId, 'confirm');
    await emit(paymentId, 'installment-received');
    const [before] = await rows(paymentId);
    await syncWith(paymentId, ({ number, receivedAt, expectedAt }) =>
      number === 1 ? to(receivedAt!, expectedAt) : {},
    );
    expect((await rows(paymentId))[0]).toEqual(before);
  });

  it('recebido a menos (RN09): as parcelas ficam guardadas antes de existir a comissão', async () => {
    const paymentId = await created();
    await emit(paymentId, 'confirm', { amountCents: 100 });
    await emit(paymentId, 'installment-received');
    const payment = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment.appliedAt).toBeNull();
    expect(await received(paymentId)).toEqual([1]);
  });

  it.each(['refund', 'dispute'])('a parcela que entra depois de %s também fica', async (event) => {
    const paymentId = await created();
    await emit(paymentId, 'confirm');
    await emit(paymentId, event);
    await emit(paymentId, 'installment-received', { installment: 1 });
    expect(await received(paymentId)).toEqual([1]);
  });

  it('a rota dev recusa a parcela fora do plano e a cobrança sem confirmação', async () => {
    const paymentId = await created();
    const status = async (event: string, body: object = {}) =>
      (await devPaymentEvent({ app, paymentId, event, body })).status;
    expect(await status('installment-received')).toBe(404);
    await emit(paymentId, 'confirm');
    expect(await status('installment-received', { installment: 4 })).toBe(404);
    expect(await status('installment-delayed', { installment: 13 })).toBe(400);
  });

  it('o kore_app não lê a tabela', async () => {
    await expect(
      app.get(PrismaService).$queryRaw`SELECT 1 FROM payment_installments LIMIT 1`,
    ).rejects.toThrow(/permission denied/);
  });
});
