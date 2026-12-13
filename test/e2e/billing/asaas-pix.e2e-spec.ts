import type { INestApplication } from '@nestjs/common';
import type { TestingModule, TestingModuleBuilder } from '@nestjs/testing';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ProcessGatewayEvent } from '@/modules/billing/application/payments/process-gateway-event.use-case';
import { ReconcilePayments } from '@/modules/billing/application/payments/reconcile-payments.use-case';
import {
  PAYMENT_LEDGER,
  type PaymentLedger,
} from '@/modules/billing/application/ports/payment-ledger.port';
import { PAYMENT_GATEWAY } from '@/modules/billing/application/ports/payment-gateway.port';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { AsaasPaymentGateway } from '@/modules/billing/infrastructure/backoffice/asaas-gateway/asaas-payment-gateway';
import { ASAAS_WEBHOOK_TOKEN_HEADER } from '@/modules/billing/infrastructure/backoffice/asaas-gateway/asaas-webhook';
import { RedisChargeLock } from '@/modules/billing/infrastructure/backoffice/asaas-gateway/charge-lock';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { REDIS_CLIENT } from '@/shared/redis/redis.module';
import { seedWedding } from '../support/factories/weddings';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { FakeAsaas } from '../support/harness/fake-asaas';
import { signedInUser } from '../support/harness/sessions';

/**
 * Publicar e pagar no Pix com o adaptador do Asaas e a rede simulada (decisões
 * 511 e 513): nenhuma chamada sai da máquina.
 */
describe('Pix pelo Asaas (Publicar e pagar RN03, RN09 e RN11; banco e Redis reais)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  const asaas = new FakeAsaas();
  const secret = 'segredo-do-webhook-do-asaas-nos-testes-0001';
  const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 4 });
  const endDate = addMonths({ day: eventDate, months: 3 });
  /** Depois das 24 h do Pix. */
  const tomorrow = () => new Date(Date.now() + 25 * 60 * 60_000);

  beforeAll(async () => {
    const override = (builder: TestingModuleBuilder) =>
      builder.overrideProvider(PAYMENT_GATEWAY).useFactory({
        inject: [REDIS_CLIENT],
        factory: (redis: Redis) =>
          new AsaasPaymentGateway({
            appEnv: 'homolog',
            apiKey: '$aact_hmlg_chave-de-teste',
            webhookSecret: secret,
            chargeLock: new RedisChargeLock(redis, { appEnv: 'test' }),
            fetch: asaas.fetch,
          }),
      });
    app = await createTestApp({ override });
    worker = await createTestWorker({ override });
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  beforeEach(() => {
    asaas.hidesDeleted = false;
  });

  async function scenario() {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: new Date(`${eventDate}T00:00:00Z`) },
    });
    return { cookie: ana.cookie, weddingId };
  }

  async function pay({
    cookie,
    weddingId,
    key = randomUUID(),
    replacesPaymentId,
  }: {
    cookie: string;
    weddingId: string;
    key?: string;
    replacesPaymentId?: string;
  }) {
    const quote = await request(app.getHttpServer())
      .get(`/v1/weddings/${weddingId}/billing/quote`)
      .set('Cookie', cookie)
      .query({ kind: 'publication', endDate, method: 'pix', installments: 1 })
      .expect(200);
    const { totalCents, priceVersion } = quote.body as { totalCents: number; priceVersion: string };
    return request(app.getHttpServer())
      .post(`/v1/weddings/${weddingId}/payments`)
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', key)
      .send({
        kind: 'publication',
        endDate,
        method: 'pix',
        installments: 1,
        payer: { name: 'Ana Beatriz Moreira', taxId: '529.982.247-25' },
        priceVersion,
        expectedTotalCents: totalCents,
        ...(replacesPaymentId ? { replacesPaymentId } : {}),
      });
  }

  async function pending() {
    const { cookie, weddingId } = await scenario();
    const response = await pay({ cookie, weddingId });
    expect(response.status).toBe(201);
    const paymentId = response.body.paymentId as string;
    const charge = asaas.payments.find((row) => row.externalReference === paymentId)!;
    return { cookie, weddingId, paymentId, charge, body: response.body as object };
  }

  async function webhook({ event, payment }: { event: string; payment: object }) {
    const id = `evt_${randomUUID()}&1`;
    await request(app.getHttpServer())
      .post('/v1/webhooks/payments/asaas')
      .set(ASAAS_WEBHOOK_TOKEN_HEADER, secret)
      .send({ id, event, payment })
      .expect(200, { received: true });
    const stored = await db.gatewayEvent.findFirstOrThrow({ where: { gatewayEventId: id } });
    await worker.get(ProcessGatewayEvent).execute({ eventId: stored.id, now: new Date() });
  }

  const state = async ({ weddingId, paymentId }: { weddingId: string; paymentId: string }) => ({
    wedding: (await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status,
    payment: (await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status,
  });
  const reconcile = ({ weddingId, now }: { weddingId: string; now: Date }) =>
    worker.get(ReconcilePayments).pending({ now, weddingId });
  const alerts = (paymentId: string) =>
    db.alert.count({ where: { entityId: paymentId, type: 'webhook_failure' } });

  it('RN03, RN04 e RN05 - paga no Pix e publica só quando o dinheiro é recebido (511(3))', async () => {
    const { weddingId, paymentId, charge, body } = await pending();
    expect(body).toMatchObject({ status: 'pending', pix: { copyPaste: `pix-${charge.id}` } });

    charge.status = 'CONFIRMED';
    await webhook({ event: 'PAYMENT_CONFIRMED', payment: charge });
    expect(await state({ weddingId, paymentId })).toEqual({ wedding: 'draft', payment: 'pending' });

    charge.status = 'RECEIVED';
    await webhook({ event: 'PAYMENT_RECEIVED', payment: charge });
    expect(await state({ weddingId, paymentId })).toEqual({
      wedding: 'published',
      payment: 'paid',
    });
    const payment = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment).toMatchObject({
      gateway: 'asaas',
      gatewayPaymentId: charge.id,
      gatewayChargedCents: payment.amountCents,
      gatewayFeeCents: 199,
    });
  });

  it('RN03 (B2-1) - criação sem resposta: 503; a mesma chave não cria outra, e a conciliação aplica a que existe', async () => {
    const { cookie, weddingId } = await scenario();
    const key = randomUUID();
    asaas.timeoutAfter = 'POST /v3/payments';
    expect((await pay({ cookie, weddingId, key })).status).toBe(503);
    expect((await pay({ cookie, weddingId, key })).status).toBe(503);
    const { id: paymentId } = await db.payment.findFirstOrThrow({ where: { weddingId } });
    const charges = asaas.payments.filter((row) => row.externalReference === paymentId);
    expect(charges).toHaveLength(1);

    charges[0].status = 'RECEIVED';
    await reconcile({ weddingId, now: new Date(Date.now() + 10 * 60_000) });
    expect(await state({ weddingId, paymentId })).toEqual({
      wedding: 'published',
      payment: 'paid',
    });
  });

  it('RN11 - o Pix vencido é removido no Asaas e cancelado, mesmo sumindo da consulta', async () => {
    const { weddingId, paymentId, charge } = await pending();
    asaas.hidesDeleted = true;
    await reconcile({ weddingId, now: tomorrow() });
    expect(charge.deleted).toBe(true);
    expect(await state({ weddingId, paymentId })).toEqual({
      wedding: 'draft',
      payment: 'canceled',
    });
  });

  it('RN07 - Gerar novo Pix remove o anterior e cria outro', async () => {
    const { cookie, weddingId, paymentId, charge } = await pending();
    asaas.hidesDeleted = true;
    const response = await pay({ cookie, weddingId, replacesPaymentId: paymentId });
    expect(response.status).toBe(201);
    expect(charge.deleted).toBe(true);
    expect((await state({ weddingId, paymentId })).payment).toBe('canceled');
  });

  it('511(3) e 513 - retido em análise não é cancelado; devolvido inteiro, o pendente vira cancelado sem estorno nem e-mail de vencido', async () => {
    const { weddingId, paymentId, charge } = await pending();
    charge.status = 'CONFIRMED';
    await reconcile({ weddingId, now: tomorrow() });
    expect(charge.deleted).toBe(false);
    expect((await state({ weddingId, paymentId })).payment).toBe('pending');
    expect(await alerts(paymentId)).toBe(0);

    charge.status = 'REFUNDED';
    charge.refunds = [{ status: 'DONE', value: charge.value }];
    await webhook({ event: 'PAYMENT_REFUNDED', payment: charge });
    expect(await state({ weddingId, paymentId })).toEqual({
      wedding: 'draft',
      payment: 'canceled',
    });
    const payment = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment).toMatchObject({ paidAt: null, refundRequestedAt: null });
    const logs = await db.applicationLog.findMany({ where: { weddingId } });
    expect(logs.find(({ action }) => action === 'payment.canceled')?.data).toMatchObject({
      reason: 'refunded_before_confirmation',
    });
    expect(logs.some(({ action }) => action.startsWith('payment.refund'))).toBe(false);
  });

  it('513 - devolução parcial ou estado desconhecido: nada muda, e a conciliação alerta', async () => {
    const { weddingId, paymentId, charge } = await pending();
    charge.status = 'REFUNDED';
    charge.refunds = [{ status: 'DONE', value: 1 }];
    await webhook({ event: 'PAYMENT_REFUNDED', payment: charge });
    await reconcile({ weddingId, now: tomorrow() });
    expect((await state({ weddingId, paymentId })).payment).toBe('pending');
    expect(charge.deleted).toBe(false);
    expect(await alerts(paymentId)).toBe(1);
  });

  it('RN03 - cobrança criada, copia e cola em falha e busca atrasada: repetir com a mesma chave não cria a segunda', async () => {
    const { cookie, weddingId } = await scenario();
    const key = randomUUID();
    asaas.failNext = { path: '/pixQrCode', status: 500 };
    asaas.listingLags = true;
    let code: request.Response;
    try {
      expect((await pay({ cookie, weddingId, key })).status).toBe(503);
      // O id já foi gravado, sem o código.
      expect(await db.payment.findFirstOrThrow({ where: { weddingId } })).toMatchObject({
        status: 'pending',
        gatewayPaymentId: expect.any(String),
        pixCopyPaste: null,
      });
      asaas.failNext = { path: '/pixQrCode', status: 404 };
      expect((await pay({ cookie, weddingId, key })).status).toBe(503);
      code = await pay({ cookie, weddingId, key });
    } finally {
      asaas.listingLags = false;
    }
    const { id } = await db.payment.findFirstOrThrow({ where: { weddingId } });
    const charges = asaas.payments.filter((row) => row.externalReference === id);
    expect(charges).toHaveLength(1);
    expect(code.status).toBe(201);
    const pixCopyPaste = `pix-${charges[0].id}`;
    expect(code.body).toMatchObject({ paymentId: id, pix: { copyPaste: pixCopyPaste } });
    // A tela do Pix lê daqui, não da resposta do pedido.
    const billing = await request(app.getHttpServer())
      .get(`/v1/weddings/${weddingId}/billing`)
      .set('Cookie', cookie)
      .expect(200);
    expect(JSON.stringify(billing.body)).toContain(`"pixCopyPaste":"${pixCopyPaste}"`);
    const saved = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(saved).toMatchObject({ status: 'pending', gatewayPaymentId: charges[0].id });
    expect(code.body).toMatchObject({ dueAt: saved.dueAt!.toISOString() });
  });

  it('RN03 - o código só entra no Pix pendente, sem código e com o mesmo id do gateway', async () => {
    const { paymentId, charge } = await pending();
    const ledger = worker.get<PaymentLedger>(PAYMENT_LEDGER);
    const record = (gatewayPaymentId: string) =>
      worker
        .get(BackofficeTransaction)
        .run(() =>
          ledger.recordPixCode({ paymentId, gatewayPaymentId, pixCopyPaste: 'novo', dueAt: null }),
        );
    const set = (data: object) => db.payment.update({ where: { id: paymentId }, data });

    expect(await record(charge.id)).toBe(false);
    await set({ pixCopyPaste: null });
    expect(await record('pay_outra')).toBe(false);
    await set({ status: 'canceled', canceledAt: new Date() });
    expect(await record(charge.id)).toBe(false);
    await set({ status: 'pending', canceledAt: null });
    expect(await record(charge.id)).toBe(true);
  });

  it.each(['/v3/customers', '/v3/payments'])(
    'RN03 - o Asaas recusa %s: 503, o pagamento segue pendente e o Admin recebe um alerta sem dado pessoal',
    async (path) => {
      const { cookie, weddingId } = await scenario();
      const key = randomUUID();
      const body = { errors: [{ code: 'invalid_value', description: 'CPF 529.982.247-25' }] };
      for (let attempt = 0; attempt < 2; attempt++) {
        asaas.failNext = { method: 'POST', path, status: 400, body };
        const response = await pay({ cookie, weddingId, key });
        expect(response.status).toBe(503);
        expect(response.body).toMatchObject({ error: 'GATEWAY_UNAVAILABLE' });
      }
      const payment = await db.payment.findFirstOrThrow({ where: { weddingId } });
      expect(payment).toMatchObject({ status: 'pending', gatewayPaymentId: null });
      const found = await db.alert.findMany({ where: { entityId: payment.id } });
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        type: 'webhook_failure',
        weddingId,
        data: { reason: 'charge_refused', paymentStatus: 'pending', codes: ['invalid_value'] },
      });
      expect(JSON.stringify(found)).not.toContain('529');
      // Corrigido o motivo, o mesmo pedido cobra.
      expect((await pay({ cookie, weddingId, key })).status).toBe(201);
    },
  );

  it('RN03 - quem perdeu a trava por prazo não solta a do outro', async () => {
    const redis = app.get<Redis>(REDIS_CLIENT);
    const lock = new RedisChargeLock(redis, { appEnv: 'test' });
    const reference = randomUUID();
    const key = `kore:test:asaas_charge:${reference}`;
    const first = await lock.acquire({ reference });
    await redis.del(key);
    const second = await lock.acquire({ reference });
    await first!.release();
    expect(await lock.acquire({ reference })).toBeNull();
    await second!.release();
    expect(await redis.exists(key)).toBe(0);
  });
});
