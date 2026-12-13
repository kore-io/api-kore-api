import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  PayPayout,
  ReconcilePayouts,
  RetryPayout,
  SendPayoutTransfer,
} from '@/modules/billing/application/payouts/payout-transfers.use-cases';
import {
  PAYOUT_LEDGER,
  type PayoutLedger,
} from '@/modules/billing/application/ports/payout-ledger.port';
import { ReleaseCommissions } from '@/modules/billing/application/payouts/release-commissions.use-case';
import { BlockWedding } from '@/modules/billing/application/wedding-lifecycle/block-wedding.use-case';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import {
  PayoutAmountMismatchError,
  PayoutNotFailedError,
  PayoutReferrerBlockedError,
  PayoutStatusConflictError,
} from '@/modules/billing/domain/payout.errors';
import {
  GatewayUnavailableError,
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import { LocalGatewayStore } from '@/modules/billing/infrastructure/backoffice/local-gateway/local-gateway.store';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { waitForInbox } from '../support/harness/mailpit';
import { devPaymentEvent, expectStatus, publishByPayment } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';

/** Espera a condição (o job do Pix de saída roda no worker). */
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
 * O Pix de saída do repasse (Repasse e Dados para receber RN05 e RN08;
 * Comissões RN05, B6-4): o Pagar com a conferência, o job, o pago, a falha, o
 * sem resposta com o Tentar de novo e a conciliação diária.
 */
describe('Repasse: o Pix de saída (Repasse RN05 e RN08; banco real)', () => {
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
  const ask = (cookie: string, expectedAmountCents: number) =>
    http()
      .post('/v1/me/referrer/payouts')
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ expectedAmountCents });
  const payout = (id: string) => db.payout.findUniqueOrThrow({ where: { id } });
  const admin = async () =>
    (await db.user.create({ data: { email: `admin.${randomUUID()}@kore.local` } })).id;

  /**
   * Juliana com os dados para receber (CPF e chave ativa) e uma comissão
   * disponível de um casamento indicado (Ana pagou; a rodada liberou).
   */
  async function juliana({ payoutData = true }: { payoutData?: boolean } = {}) {
    const seeded = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
    if (payoutData) {
      await db.referrer.update({
        where: { id: referrer.id },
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
          referrerId: referrer.id,
          keyType: 'email',
          keyEncrypted: await app.get<FieldCipher>(FIELD_CIPHER).encrypt({
            plaintext: 'juliana@pradoassessoria.com.br',
            context: { table: 'referrer_pix_keys', column: 'key_encrypted' },
          }),
          keyHash: `hash-${randomUUID()}`,
          keyMasked: 'jul***@pradoassessoria.com.br',
          status: 'active',
          confirmedAt: new Date(),
          activeFrom: new Date(),
        },
      });
    }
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
    const commission = await db.commission.findUniqueOrThrow({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
    });
    await worker.get(ReleaseCommissions).execute({
      now: new Date(commission.availableAt.getTime() + 60_000),
      referrerId: referrer.id,
    });
    return {
      ...seeded,
      referrerId: referrer.id,
      ana,
      weddingId,
      paymentId,
      commission,
      cookie: await openSession({ app, userId: seeded.userId }),
    };
  }

  /** Juliana pediu o repasse da comissão; o Admin toca em Pagar. */
  async function requested() {
    const person = await juliana();
    const created = await ask(person.cookie, person.commission.amountCents).expect(201);
    const { email } = await db.user.findUniqueOrThrow({ where: { id: person.userId } });
    return { ...person, email, payoutId: created.body.id as string };
  }

  it('RN05 - Pagar: processing, o Pix sai pelo job para a chave do pedido; o gateway confirma e fica pago, com o e-mail', async () => {
    const person = await requested();
    const adminId = await admin();

    await worker.get(PayPayout).execute({
      payoutId: person.payoutId,
      adminUserId: adminId,
      idempotencyKey: randomUUID(),
      now: new Date(),
    });

    const { externalRef } = await payout(person.payoutId);
    const transfer = await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );
    expect(transfer).toMatchObject({
      amount_cents: person.commission.amountCents,
      status: 'processing',
    });
    expect(await payout(person.payoutId)).toMatchObject({
      status: 'processing',
      paidByUserId: adminId,
    });
    // Pagar de novo não manda outro Pix.
    await expect(
      worker.get(PayPayout).execute({
        payoutId: person.payoutId,
        adminUserId: adminId,
        idempotencyKey: randomUUID(),
        now: new Date(),
      }),
    ).rejects.toThrow(PayoutStatusConflictError);

    expectStatus(await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-paid' }), 200);

    expect(await payout(person.payoutId)).toMatchObject({
      status: 'paid',
      gatewayTransferId: transfer!.id,
    });
    expect(
      await db.commission.findUniqueOrThrow({ where: { id: person.commission.id } }),
    ).toMatchObject({
      status: 'paid',
    });
    // O log (Mudanças no modelo de dados; decisão 275): payout.paid, pelo sistema.
    expect(
      await db.applicationLog.findFirst({
        where: { action: 'payout.paid', entityType: 'payout', entityId: person.payoutId },
      }),
    ).toMatchObject({
      actorKind: 'system',
      data: expect.objectContaining({
        amountCents: person.commission.amountCents,
        previousStatus: 'processing',
        gatewayTransferId: transfer!.id,
      }),
    });
    const [mail] = await waitForInbox({ to: person.email! });
    expect(mail.Subject).toBe('Repasse pago');
    const balances = await http()
      .get('/v1/me/referrer/commissions')
      .set('Cookie', person.cookie)
      .expect(200);
    expect(balances.body.balances).toMatchObject({
      receivedCents: person.commission.amountCents,
      inPayoutCents: 0,
    });
  });

  it('RN05 (B7-3) - a conferência antes de pagar: valor diferente, indicador bloqueado e repasse que não está solicitado', async () => {
    const mismatch = await requested();
    // O Admin liberou sem recalcular: uma comissão estornada continua no pedido.
    await db.commission.update({
      where: { id: mismatch.commission.id },
      data: { status: 'reversed', reversedAt: new Date() },
    });
    await db.payout.update({
      where: { id: mismatch.payoutId },
      data: { status: 'requested', holdReason: null },
    });
    await expect(
      worker.get(PayPayout).execute({
        payoutId: mismatch.payoutId,
        adminUserId: await admin(),
        idempotencyKey: randomUUID(),
        now: new Date(),
      }),
    ).rejects.toThrow(PayoutAmountMismatchError);

    const blocked = await requested();
    await db.referrer.update({ where: { id: blocked.referrerId }, data: { status: 'blocked' } });
    await expect(
      worker.get(PayPayout).execute({
        payoutId: blocked.payoutId,
        adminUserId: await admin(),
        idempotencyKey: randomUUID(),
        now: new Date(),
      }),
    ).rejects.toThrow(PayoutReferrerBlockedError);
    expect(await payout(blocked.payoutId)).toMatchObject({ status: 'requested' });
  });

  it('RN05 - falha definitiva: volta a solicitado, com o motivo e o alerta payout_failed', async () => {
    const person = await requested();
    await worker.get(PayPayout).execute({
      payoutId: person.payoutId,
      adminUserId: await admin(),
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    const { externalRef } = await payout(person.payoutId);
    await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );

    expectStatus(
      await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-failed' }),
      200,
    );

    expect(await payout(person.payoutId)).toMatchObject({
      status: 'requested',
      lastError: 'pix_key_not_found',
      paidAt: null,
    });
    expect(
      await db.applicationLog.findFirst({
        where: { action: 'payout.failed', entityType: 'payout', entityId: person.payoutId },
      }),
    ).toMatchObject({
      actorKind: 'system',
      data: expect.objectContaining({ previousStatus: 'processing', error: 'pix_key_not_found' }),
    });
    expect(
      await db.alert.count({
        where: { type: 'payout_failed', entityId: person.payoutId, status: 'open' },
      }),
    ).toBe(1);
  });

  it('RN05 (B7-2) - sem resposta: fica em processamento com o alerta; o Tentar de novo consulta antes e manda uma vez só', async () => {
    const person = await requested();
    const { externalRef } = await payout(person.payoutId);
    await app.get(LocalGatewayStore).failNextCalls({ count: 1, scope: externalRef });
    await worker.get(PayPayout).execute({
      payoutId: person.payoutId,
      adminUserId: await admin(),
      idempotencyKey: randomUUID(),
      now: new Date(),
    });

    const stuck = await until(
      () => payout(person.payoutId),
      (value) => value.lastError === 'gateway_unavailable',
    );
    expect(stuck.status).toBe('processing');
    expect(
      await app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
    ).toBeNull();
    expect(
      await db.alert.count({
        where: { type: 'payout_failed', entityId: person.payoutId, status: 'open' },
      }),
    ).toBe(1);

    expect(
      await worker
        .get(RetryPayout)
        .execute({ payoutId: person.payoutId, adminUserId: await admin(), now: new Date() }),
    ).toBe('pending');
    await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );
    // Achou na consulta: aplica, sem mandar de novo.
    expect(
      await worker.get(SendPayoutTransfer).execute({ payoutId: person.payoutId, now: new Date() }),
    ).toBe('pending');
  });

  /** Juliana com o repasse em processamento e o job ainda por rodar. */
  async function processing() {
    const person = await requested();
    const { externalRef } = await payout(person.payoutId);
    await db.payout.update({
      where: { id: person.payoutId },
      data: { status: 'processing', processingAt: new Date() },
    });
    return { ...person, externalRef };
  }
  const openAlerts = (payoutId: string) =>
    db.alert.findMany({
      where: { type: 'payout_failed', entityId: payoutId, status: 'open' },
      select: { data: true },
    });
  const transferOf = (externalReference: string) =>
    app.get(LocalGatewayStore).transferByReference({ externalReference });
  const kmsDown = () => {
    const error = Object.assign(new Error('KMS fora'), { name: 'KeyManagementError' });
    return jest.spyOn(worker.get<FieldCipher>(FIELD_CIPHER), 'decrypt').mockRejectedValue(error);
  };

  it('RN05 (B7-2) - com o KMS fora: nenhum Pix sai, fica em processamento com o alerta; o Tentar de novo manda um só', async () => {
    const { payoutId, externalRef } = await processing();
    const send = jest.spyOn(worker.get<PaymentGateway>(PAYMENT_GATEWAY), 'sendPixTransfer');
    const kms = kmsDown();
    try {
      expect(await worker.get(SendPayoutTransfer).execute({ payoutId, now: new Date() })).toBe(
        'pending',
      );
      expect(send).not.toHaveBeenCalled();
      expect(await transferOf(externalRef)).toBeNull();
      expect(await payout(payoutId)).toMatchObject({
        status: 'processing',
        lastError: 'pix_key_unavailable',
      });
      expect(await openAlerts(payoutId)).toEqual([{ data: { reason: 'pix_key_unavailable' } }]);

      kms.mockRestore();
      await worker
        .get(RetryPayout)
        .execute({ payoutId, adminUserId: await admin(), now: new Date() });
      await until(
        () => transferOf(externalRef),
        (value) => value !== null,
      );
      await worker.get(SendPayoutTransfer).execute({ payoutId, now: new Date() });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      kms.mockRestore();
      send.mockRestore();
    }
  });

  it('RN05 - com o KMS fora e o Pix já no gateway: aplica a consulta, sem decifrar nem alertar', async () => {
    const { payoutId, externalRef } = await processing();
    const gateway = worker.get<PaymentGateway>(PAYMENT_GATEWAY);
    const consult = jest.spyOn(gateway, 'getPixTransfer').mockResolvedValue({
      externalReference: externalRef,
      gatewayTransferId: randomUUID(),
      status: 'paid',
      failureReason: null,
    });
    const kms = kmsDown();
    try {
      expect(await worker.get(SendPayoutTransfer).execute({ payoutId, now: new Date() })).toBe(
        'paid',
      );
      expect(kms).not.toHaveBeenCalledWith(
        expect.objectContaining({
          context: { table: 'referrer_pix_keys', column: 'key_encrypted' },
        }),
      );
      expect(await openAlerts(payoutId)).toEqual([]);
    } finally {
      kms.mockRestore();
      consult.mockRestore();
    }
  });

  it('RN05 - o repasse concluído enquanto o envio esperava não ganha erro nem alerta', async () => {
    const { payoutId } = await processing();
    const gateway = worker.get<PaymentGateway>(PAYMENT_GATEWAY);
    const send = jest.spyOn(gateway, 'sendPixTransfer').mockImplementation(async () => {
      await db.payout.update({
        where: { id: payoutId },
        data: { status: 'paid', paidAt: new Date(), paidByUserId: await admin() },
      });
      throw new GatewayUnavailableError();
    });
    try {
      expect(await worker.get(SendPayoutTransfer).execute({ payoutId, now: new Date() })).toBe(
        'unchanged',
      );
      expect(await payout(payoutId)).toMatchObject({ status: 'paid', lastError: null });
      expect(await openAlerts(payoutId)).toEqual([]);
    } finally {
      send.mockRestore();
    }
  });

  it('Comissões RN05 (B6-4) - estornada durante o Pix que falha: a comissão vira estornada e o repasse fica retido, sem ajuste', async () => {
    const person = await requested();
    await worker.get(PayPayout).execute({
      payoutId: person.payoutId,
      adminUserId: await admin(),
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    const { externalRef } = await payout(person.payoutId);
    await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );
    await http()
      .post(`/v1/weddings/${person.weddingId}/payments/${person.paymentId}/refund-request`)
      .set('Cookie', person.ana.cookie)
      .set('Origin', APP_ORIGIN)
      .send({})
      .expect(202);
    expectStatus(await devPaymentEvent({ app, paymentId: person.paymentId, event: 'refund' }), 200);

    expectStatus(
      await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-failed' }),
      200,
    );

    expect(
      await db.commission.findUniqueOrThrow({ where: { id: person.commission.id } }),
    ).toMatchObject({ status: 'reversed' });
    expect(await payout(person.payoutId)).toMatchObject({ status: 'held', holdReason: 'refund' });
    expect(
      await db.commissionAdjustment.count({ where: { commissionId: person.commission.id } }),
    ).toBe(0);
  });

  it('decisão 290(3) - casamento bloqueado durante o Pix que falha: na volta, a comissão vira blocked/wedding_blocked e o repasse fica retido por commission_blocked', async () => {
    const person = await requested();
    const adminUserId = await admin();
    await worker.get(PayPayout).execute({
      payoutId: person.payoutId,
      adminUserId,
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    const { externalRef } = await payout(person.payoutId);
    await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );
    expect(
      await app.get(BlockWedding).block({
        weddingId: person.weddingId,
        byUserId: adminUserId,
        reason: 'Denúncia',
        now: new Date(),
      }),
    ).toBe('blocked');
    // No processamento, ela segue o Pix (Repasse B6-4).
    expect(
      (await db.commission.findUniqueOrThrow({ where: { id: person.commission.id } })).status,
    ).toBe('available');

    expectStatus(
      await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-failed' }),
      200,
    );

    expect(
      await db.commission.findUniqueOrThrow({ where: { id: person.commission.id } }),
    ).toMatchObject({ status: 'blocked', blockReason: 'wedding_blocked' });
    expect(await payout(person.payoutId)).toMatchObject({
      status: 'held',
      holdReason: 'commission_blocked',
    });
    const line = await db.applicationLog.findFirstOrThrow({
      where: { action: 'commission.blocked', entityId: person.commission.id },
    });
    expect(line).toMatchObject({
      actorKind: 'system',
      data: expect.objectContaining({ blockReason: 'wedding_blocked', adminUserId }),
    });
  });

  it('decisão 444(5) (296(3)) - o Admin desbloqueou a comissão do casamento bloqueado: o Pix que falha não a rebloqueia', async () => {
    const person = await juliana();
    const adminStaff = await staffUser({ app, role: 'admin' });
    await app.get(BlockWedding).block({
      weddingId: person.weddingId,
      byUserId: adminStaff.userId,
      reason: 'Denúncia',
      now: new Date(),
    });
    expect(
      (await db.commission.findUniqueOrThrow({ where: { id: person.commission.id } })).blockReason,
    ).toBe('wedding_blocked');
    expectStatus(
      await http()
        .post(`/v1/admin/commissions/${person.commission.id}/unblock`)
        .set('Cookie', adminStaff.cookie)
        .set('Origin', APP_ORIGIN)
        .send({ reason: 'Casamento em análise, comissão liberada' }),
      200,
    );
    await worker.get(ReleaseCommissions).execute({
      now: new Date(person.commission.availableAt.getTime() + 60_000),
      referrerId: person.referrerId,
    });
    const created = await ask(person.cookie, person.commission.amountCents).expect(201);
    const payoutId = created.body.id as string;
    await worker.get(PayPayout).execute({
      payoutId,
      adminUserId: adminStaff.userId,
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    const { externalRef } = await payout(payoutId);
    await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );

    expectStatus(
      await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-failed' }),
      200,
    );

    expect(
      await db.commission.findUniqueOrThrow({ where: { id: person.commission.id } }),
    ).toMatchObject({ status: 'available', blockReason: null });
    expect(await payout(payoutId)).toMatchObject({ status: 'requested', holdReason: null });
  });

  it('Comissões RN05 (B6-4) - estornada durante o Pix: o repasse pago leva o ajuste negativo', async () => {
    const person = await requested();
    await worker.get(PayPayout).execute({
      payoutId: person.payoutId,
      adminUserId: await admin(),
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    const { externalRef } = await payout(person.payoutId);
    await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );
    await http()
      .post(`/v1/weddings/${person.weddingId}/payments/${person.paymentId}/refund-request`)
      .set('Cookie', person.ana.cookie)
      .set('Origin', APP_ORIGIN)
      .send({})
      .expect(202);
    expectStatus(await devPaymentEvent({ app, paymentId: person.paymentId, event: 'refund' }), 200);
    // Em processamento, a comissão fica retida pelo pedido e não é estornada (o Pix decide).
    expect(
      await db.commission.findUniqueOrThrow({ where: { id: person.commission.id } }),
    ).toMatchObject({
      status: 'held',
    });

    expectStatus(await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-paid' }), 200);

    expect(
      await db.commission.findUniqueOrThrow({ where: { id: person.commission.id } }),
    ).toMatchObject({
      status: 'paid',
    });
    expect(
      await db.commissionAdjustment.findMany({
        where: { commissionId: person.commission.id },
        select: { amountCents: true, reason: true },
      }),
    ).toEqual([{ amountCents: -person.commission.amountCents, reason: 'refund' }]);
  });

  it('516(4) - o alerta aberto segue o motivo de maior risco, até o banco responder', async () => {
    const { payoutId, externalRef } = await processing();
    const gateway = worker.get<PaymentGateway>(PAYMENT_GATEWAY);
    const attempt = () => worker.get(SendPayoutTransfer).execute({ payoutId, now: new Date() });
    const reasonIs = async (reason: string) => {
      expect(await openAlerts(payoutId)).toEqual([{ data: { reason } }]);
      expect((await payout(payoutId)).lastError).toBe(reason);
    };
    const kms = kmsDown();
    const send = jest
      .spyOn(gateway, 'sendPixTransfer')
      .mockRejectedValueOnce(new GatewayUnavailableError());
    try {
      await attempt();
      await reasonIs('pix_key_unavailable');
      // O envio sem resposta: o Pix pode ter saído.
      kms.mockRestore();
      await attempt();
      expect(send).toHaveBeenCalledTimes(1);
      await reasonIs('gateway_unavailable');
      // Nem a chave que não abre nem a consulta que não acha voltam atrás.
      const again = kmsDown();
      await attempt();
      again.mockRestore();
      await reasonIs('gateway_unavailable');
      await worker.get(ReconcilePayouts).execute({ now: new Date(), payoutId });
      await reasonIs('gateway_unavailable');

      // O Admin resolve o alerta à mão: o motivo do repasse continua valendo no novo.
      await db.alert.updateMany({
        where: { entityId: payoutId, type: 'payout_failed' },
        data: { status: 'resolved', resolvedAt: new Date(), resolvedByUserId: await admin() },
      });
      const third = kmsDown();
      await attempt();
      third.mockRestore();
      await reasonIs('gateway_unavailable');

      // O banco recusa em definitivo: o repasse se resolveu, e vale o motivo dele.
      await attempt();
      expectStatus(
        await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-failed' }),
        200,
      );
      await reasonIs('pix_key_not_found');
      expect((await payout(payoutId)).status).toBe('requested');
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('516(4) e 517(2) - um novo Pagar recomeça: nem o motivo nem o aceite anteriores valem', async () => {
    const { payoutId } = await requested();
    await db.payout.update({
      where: { id: payoutId },
      data: { lastError: 'gateway_unavailable', transferAcceptedAt: new Date() },
    });
    const kms = kmsDown();
    try {
      await worker.get(PayPayout).execute({
        payoutId,
        adminUserId: await admin(),
        idempotencyKey: randomUUID(),
        now: new Date(),
      });
      const stuck = await until(
        () => payout(payoutId),
        (value) => value.lastError !== null,
      );
      expect(stuck).toMatchObject({ lastError: 'pix_key_unavailable', transferAcceptedAt: null });
    } finally {
      kms.mockRestore();
    }
  });

  describe('517 - o sistema resolve o alerta quando o Pix anda', () => {
    const DAY = 24 * 60 * 60_000;
    const send = (payoutId: string, now = new Date()) =>
      worker.get(SendPayoutTransfer).execute({ payoutId, now });
    const reconcile = (payoutId: string, now = new Date()) =>
      worker.get(ReconcilePayouts).execute({ payoutId, now });
    const alertsOf = (payoutId: string) =>
      db.alert.findMany({
        where: { type: 'payout_failed', entityId: payoutId },
        orderBy: { createdAt: 'asc' },
      });
    const reasons = async (payoutId: string) =>
      (await openAlerts(payoutId)).map(({ data }) => (data as { reason: string }).reason);
    const resolvedLogs = (alertId: string) =>
      db.applicationLog.findMany({ where: { action: 'alert.resolved', entityId: alertId } });
    /** Em processamento, com o alerta de que a chave não abriu. */
    async function keyless() {
      const person = await processing();
      const kms = kmsDown();
      await send(person.payoutId);
      kms.mockRestore();
      expect(await reasons(person.payoutId)).toEqual(['pix_key_unavailable']);
      return person;
    }
    const retry = async (payoutId: string) =>
      worker.get(RetryPayout).execute({ payoutId, adminUserId: await admin(), now: new Date() });

    it('(1) KMS fora, envio aceito e pago: o alerta se resolve no aceite, com o Log do sistema', async () => {
      const { payoutId, externalRef } = await keyless();
      expect(await send(payoutId)).toBe('pending');

      const accepted = await payout(payoutId);
      expect(accepted).toMatchObject({ status: 'processing', lastError: null });
      expect(accepted.transferAcceptedAt).not.toBeNull();
      const [alert] = await alertsOf(payoutId);
      expect(alert).toMatchObject({ status: 'resolved', resolvedByUserId: null });
      expect(await resolvedLogs(alert.id)).toEqual([
        expect.objectContaining({
          actorKind: 'system',
          actorUserId: null,
          data: { type: 'payout_failed', payoutId },
        }),
      ]);
      // Com o Pix em andamento, não há o que tentar de novo.
      await expect(retry(payoutId)).rejects.toBeInstanceOf(PayoutNotFailedError);

      expectStatus(
        await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-paid' }),
        200,
      );
      expect((await payout(payoutId)).status).toBe('paid');
      expect(await alertsOf(payoutId)).toHaveLength(1);
      expect(await resolvedLogs(alert.id)).toHaveLength(1);
    });

    it('(1) o pago com o alerta ainda aberto também o resolve', async () => {
      const { payoutId, externalRef } = await processing();
      await send(payoutId);
      const consult = jest
        .spyOn(worker.get<PaymentGateway>(PAYMENT_GATEWAY), 'getPixTransfer')
        .mockRejectedValueOnce(new GatewayUnavailableError());
      await send(payoutId);
      consult.mockRestore();
      expect(await reasons(payoutId)).toEqual(['gateway_unavailable']);
      expectStatus(
        await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-paid' }),
        200,
      );
      expect(await reasons(payoutId)).toEqual([]);
    });

    it('(2) depois do aceite, a falha abre outro alerta, que nunca diz que o Pix não foi enviado', async () => {
      const { payoutId } = await keyless();
      await send(payoutId);
      const consult = jest
        .spyOn(worker.get<PaymentGateway>(PAYMENT_GATEWAY), 'getPixTransfer')
        .mockResolvedValueOnce(null);
      const kms = kmsDown();
      await send(payoutId);
      kms.mockRestore();
      consult.mockRestore();
      expect(await reasons(payoutId)).toEqual(['transfer_not_found']);
      expect(await alertsOf(payoutId)).toHaveLength(2);
    });

    it('(3) aceito e sem desfecho há mais de 24 horas: o alerta abre de novo e fica', async () => {
      const { payoutId, externalRef } = await processing();
      const start = new Date();
      await send(payoutId, start);
      await reconcile(payoutId, new Date(start.getTime() + DAY));
      expect(await reasons(payoutId)).toEqual([]);

      const late = new Date(start.getTime() + DAY + 1);
      await reconcile(payoutId, late);
      expect(await reasons(payoutId)).toEqual(['gateway_unavailable']);
      await reconcile(payoutId, late);
      expect(await reasons(payoutId)).toEqual(['gateway_unavailable']);
      expect((await payout(payoutId)).transferAcceptedAt).toEqual(start);

      expectStatus(
        await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-paid' }),
        200,
      );
      expect(await reasons(payoutId)).toEqual([]);
    });

    it('(3) a consulta sem resposta também abre o alerta depois das 24 horas, e só depois', async () => {
      const { payoutId, externalRef } = await processing();
      const start = new Date();
      await send(payoutId, start);
      const silent = async (at: number) => {
        await app.get(LocalGatewayStore).failNextCalls({ count: 1, scope: externalRef });
        await reconcile(payoutId, new Date(at));
        return reasons(payoutId);
      };
      expect(await silent(start.getTime() + DAY)).toEqual([]);
      expect(await silent(start.getTime() + DAY + 1)).toEqual(['gateway_unavailable']);
      expect(await payout(payoutId)).toMatchObject({
        status: 'processing',
        lastError: 'gateway_unavailable',
        transferAcceptedAt: start,
      });
    });

    it('corrida - o Tentar de novo espera o aceite que resolve o alerta, e é recusado', async () => {
      const { payoutId } = await keyless();
      const sent = jest.spyOn(worker.get<PaymentGateway>(PAYMENT_GATEWAY), 'sendPixTransfer');
      const ledger = worker.get<PayoutLedger>(PAYOUT_LEDGER);
      const resolve = ledger.resolveFailedAlert.bind(ledger);
      const adminUserId = await admin();
      // Criado fora da transação do envio, para o clique ter a dele.
      let click = () => {};
      const attempt = new Promise<void>((done) => (click = done))
        .then(() => worker.get(RetryPayout).execute({ payoutId, adminUserId, now: new Date() }))
        .catch((error: unknown) => error);
      let early = false;
      const spy = jest.spyOn(ledger, 'resolveFailedAlert').mockImplementation(async (input) => {
        await resolve(input);
        // Com o alerta resolvido e nada gravado ainda, o Admin clica.
        click();
        early = await Promise.race([
          attempt.then(() => true),
          new Promise<false>((done) => setTimeout(() => done(false), 300)),
        ]);
      });
      try {
        await send(payoutId);
        expect(early).toBe(false);
        expect(await attempt).toBeInstanceOf(PayoutNotFailedError);
        expect(sent).toHaveBeenCalledTimes(1);
        expect(await reasons(payoutId)).toEqual([]);
      } finally {
        spy.mockRestore();
        sent.mockRestore();
      }
    });

    it('corrida - o Tentar de novo já passou da conferência quando o Pix é aceito: sai um Pix só', async () => {
      const { payoutId } = await keyless();
      const gateway = worker.get<PaymentGateway>(PAYMENT_GATEWAY);
      const sent = jest.spyOn(gateway, 'sendPixTransfer');
      // A consulta do Admin não acha; antes de ela voltar, a outra tentativa envia.
      const consult = jest.spyOn(gateway, 'getPixTransfer').mockImplementationOnce(async () => {
        consult.mockRestore();
        await send(payoutId);
        return null;
      });
      try {
        expect(await retry(payoutId)).toBe('pending');
        await send(payoutId);
        expect(sent).toHaveBeenCalledTimes(1);
        expect(await reasons(payoutId)).toEqual([]);
        expect((await payout(payoutId)).status).toBe('processing');
      } finally {
        sent.mockRestore();
      }
    });
  });

  it('Casos de borda - a conciliação diária: o repasse em processamento sem Pix no gateway fica com o alerta', async () => {
    const person = await requested();
    // Em processamento, mas o Pix nunca chegou ao gateway (o job se perdeu).
    await db.payout.update({
      where: { id: person.payoutId },
      data: { status: 'processing', processingAt: new Date() },
    });

    const tally = await worker
      .get(ReconcilePayouts)
      .execute({ now: new Date(), payoutId: person.payoutId });

    expect(tally.pending).toBe(1);
    expect(await payout(person.payoutId)).toMatchObject({
      status: 'processing',
      lastError: 'transfer_not_found',
    });
    expect(
      await db.alert.count({
        where: { type: 'payout_failed', entityId: person.payoutId, status: 'open' },
      }),
    ).toBe(1);
  });

  it('Casos de borda - o repasse pago durante a consulta da conciliação não ganha erro nem alerta', async () => {
    const { payoutId } = await requested();
    await db.payout.update({
      where: { id: payoutId },
      data: { status: 'processing', processingAt: new Date() },
    });
    // A consulta lê "não achei" e, antes de ela voltar, o webhook conclui o repasse.
    const consult = jest
      .spyOn(worker.get<PaymentGateway>(PAYMENT_GATEWAY), 'getPixTransfer')
      .mockImplementation(async () => {
        await db.payout.update({
          where: { id: payoutId },
          data: { status: 'paid', paidAt: new Date(), paidByUserId: await admin() },
        });
        return null;
      });
    try {
      const tally = await worker.get(ReconcilePayouts).execute({ now: new Date(), payoutId });
      expect(tally).toMatchObject({ pending: 0, unchanged: 1 });
    } finally {
      consult.mockRestore();
    }
    expect(await payout(payoutId)).toMatchObject({ status: 'paid', lastError: null });
    expect(await db.alert.count({ where: { type: 'payout_failed', entityId: payoutId } })).toBe(0);
  });
});
