import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { ReleaseCommissions } from '@/modules/billing/application/payouts/release-commissions.use-case';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { TAX_ID_HASHER, type TaxIdHasher } from '@/shared/crypto/application/tax-id-hasher.port';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import {
  devPaymentEvent,
  expectStatus,
  payForExtension,
  publishByPayment,
  randomCpf,
} from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
const DAY = 86_400_000;
const day = (value: string) => new Date(`${value}T00:00:00Z`);

/**
 * As comissões do indicador (Comissões do indicador RN01 a RN06), nascendo na
 * aplicação do pagamento e mudando com a liberação, o reembolso e a contestação.
 */
describe('Comissões do indicador (Comissões RN01 a RN06; banco real)', () => {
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

  /** Ana, indicada por Juliana (20%), publica no cartão. */
  async function published({
    referrer = 'active',
    ratePercent = 20,
    selfReferral = false,
    installments,
  }: {
    referrer?: 'active' | 'blocked' | 'none';
    ratePercent?: number;
    selfReferral?: boolean;
    installments?: number;
  } = {}) {
    const ana = await signedInUser({ app });
    // Um CPF por rodada: o hash do indicador é único no kore_test compartilhado.
    const payerTaxId = randomCpf();
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({ where: { id: weddingId }, data: { eventDate: day(eventDate) } });
    let referrerId: string | null = null;
    if (referrer !== 'none') {
      const juliana = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
      const row = await db.referrer.findUniqueOrThrow({ where: { userId: juliana.userId } });
      referrerId = row.id;
      const taxIdHash = selfReferral
        ? app.get<TaxIdHasher>(TAX_ID_HASHER).digest({ taxId: payerTaxId }).hash
        : null;
      await db.referrer.update({
        where: { id: row.id },
        data: {
          ratePercent,
          ...(referrer === 'blocked' ? { status: 'blocked' } : {}),
          ...(taxIdHash
            ? { taxIdType: 'cpf', taxIdHash, taxIdHashVersion: 1, taxIdEncrypted: 'x' }
            : {}),
        },
      });
      await db.wedding.update({
        where: { id: weddingId },
        data: { referrerId: row.id, referralSource: 'referral_link' },
      });
    }
    const { paymentId } = await publishByPayment({
      app,
      cookie: ana.cookie,
      weddingId,
      endDate,
      payerTaxId,
      installments,
    });
    return { ana, weddingId, paymentId, referrerId };
  }

  const commissionOf = (paymentId: string) =>
    db.commission.findUnique({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
    });
  /** As ações do log da comissão, na ordem (Mudanças no modelo de dados; decisão 275). */
  const logActionsOf = async (paymentId: string) => {
    const commission = await commissionOf(paymentId);
    const rows = await db.applicationLog.findMany({
      where: { entityType: 'commission', entityId: commission!.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // Sem ordem: os eventos do gateway local podem ser aplicados fora da ordem
    // em que o teste os manda (a fila), e duas linhas podem cair no mesmo ms.
    return rows.map((row) => row.action).sort();
  };
  const dispute = (paymentId: string, event: string) =>
    devPaymentEvent({ app, paymentId, event }).then((response) => expectStatus(response, 200));

  it('RN01 - nasce na aplicação: base sem os juros, 20%, ao centavo, aguardando liberação por 30 dias', async () => {
    const { paymentId } = await published();
    const payment = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const commission = await commissionOf(paymentId);
    const base = payment.amountCents - payment.installmentInterestCents;
    expect(commission).toMatchObject({
      status: 'pending',
      blockReason: null,
      ratePercent: 20,
      baseAmountCents: base,
      amountCents: Math.floor((base * 20 + 50) / 100),
      payoutId: null,
    });
    expect(commission!.availableAt.getTime() - payment.paidAt!.getTime()).toBe(30 * DAY);
    // O log (decisão 275): commission.created, pelo sistema, com o casamento.
    const [created] = await db.applicationLog.findMany({
      where: { entityType: 'commission', entityId: commission!.id },
    });
    expect(created).toMatchObject({
      action: 'commission.created',
      actorKind: 'system',
      weddingId: payment.weddingId,
      data: expect.objectContaining({ amountCents: commission!.amountCents, status: 'pending' }),
    });
  });

  it('RN01 - sem indicador, ou com 0%, não nasce', async () => {
    expect(await commissionOf((await published({ referrer: 'none' })).paymentId)).toBeNull();
    expect(await commissionOf((await published({ ratePercent: 0 })).paymentId)).toBeNull();
  });

  it('RN03 e RN04 - autoindicação e indicador bloqueado: nasce bloqueada', async () => {
    const self = await published({ selfReferral: true });
    expect(await commissionOf(self.paymentId)).toMatchObject({
      status: 'blocked',
      blockReason: 'self_referral',
    });
    // As duas linhas nascem na mesma transação e no mesmo milissegundo: sem ordem entre elas.
    expect(await logActionsOf(self.paymentId)).toEqual([
      'commission.blocked',
      'commission.created',
    ]);
    expect(await commissionOf((await published({ referrer: 'blocked' })).paymentId)).toMatchObject({
      status: 'blocked',
      blockReason: 'referrer_blocked',
    });
  });

  it('RN01 - a extensão também gera comissão', async () => {
    const { ana, weddingId } = await published();
    const created = expectStatus(
      await payForExtension({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate: addMonths({ day: endDate, months: 1 }),
      }),
      201,
    );
    const extensionId = created.body.paymentId as string;
    await dispute(extensionId, 'confirm');
    const extension = await db.payment.findUniqueOrThrow({ where: { id: extensionId } });
    expect(await commissionOf(extensionId)).toMatchObject({
      status: 'pending',
      amountCents: Math.floor((extension.amountCents * 20 + 50) / 100),
    });
  });

  it('RN02 e RN09 - a liberação pela data em São Paulo, com a notificação commission à indicadora', async () => {
    const { paymentId, referrerId, weddingId } = await published();
    const release = worker.get(ReleaseCommissions);
    const commission = (await commissionOf(paymentId))!;
    const releaseDay = localDate({ at: commission.availableAt, timezone: 'America/Sao_Paulo' });

    // Na véspera, nada.
    const eve = new Date(`${releaseDay}T03:00:00Z`).getTime() - DAY + 4 * 3_600_000;
    expect(await release.execute({ now: new Date(eve), referrerId: referrerId! })).toEqual({
      released: 0,
    });
    // Às 4h do dia, mesmo antes da hora do pagamento.
    const at4am = new Date(`${releaseDay}T07:00:00Z`);
    expect(await release.execute({ now: at4am, referrerId: referrerId! })).toEqual({ released: 1 });
    expect(await commissionOf(paymentId)).toMatchObject({ status: 'available' });
    expect(await logActionsOf(paymentId)).toEqual(['commission.available', 'commission.created']);
    const referrer = await db.referrer.findUniqueOrThrow({ where: { id: referrerId! } });
    // Os dois avisos da rodada têm o mesmo createdAt: cada um pelo seu groupKey, sem contar com a
    // ordem do banco.
    const notices = await db.notification.findMany({
      where: { userId: referrer.userId, type: 'commission' },
    });
    expect(notices).toHaveLength(2);
    const noticeOf = (groupKey: string) => notices.find((row) => row.groupKey === groupKey);
    expect(noticeOf(`commission:${commission.id}`)).toMatchObject({
      weddingId,
      payload: [{ amountCents: commission.amountCents, partnerNames: ['Ana', 'Marcos'] }],
    });
    // 524(5): a comissão sozinha já passa do mínimo do repasse.
    expect(noticeOf(`commission-minimum:${commission.id}`)).toMatchObject({
      weddingId,
      payload: [{ kind: 'payout_minimum', amountCents: commission.amountCents }],
    });
    expect(await release.execute({ now: at4am, referrerId: referrerId! })).toEqual({ released: 0 });
  });

  /**
   * A comissão de antes da divisão, num cartão em 2x: uma linha só, sem o prazo separado e sem a
   * entrada da parcela (as que já existem em produção, ou a versão anterior no ar de novo).
   */
  async function withoutReceipt(data: { availableAt?: Date } = {}) {
    const scene = await published({ installments: 2 });
    const where = { paymentId: scene.paymentId };
    const parts = await db.commission.findMany({ where, orderBy: { installmentNumber: 'asc' } });
    const { paidAt } = await db.payment.findUniqueOrThrow({ where: { id: scene.paymentId } });
    await db.commission.deleteMany({ where });
    await db.commission.create({
      data: {
        ...parts[0],
        id: undefined,
        installmentNumber: 1,
        installmentCount: 1,
        amountCents: parts.reduce((sum, part) => sum + part.amountCents, 0),
        baseAmountCents: parts.reduce((sum, part) => sum + part.baseAmountCents, 0),
        availableAt: new Date(paidAt!.getTime() + 30 * DAY),
        holdUntil: null,
        ...data,
        receivedAt: null,
      },
    });
    return { ...scene, referrerId: scene.referrerId! };
  }

  it('524(1) - a vencida sem a parcela recebida não libera nem segura a recebida', async () => {
    const { referrerId } = await withoutReceipt();
    const other = await published();
    await db.commission.updateMany({
      where: { paymentId: other.paymentId },
      data: { referrerId },
    });
    const now = new Date(Date.now() + 31 * DAY);
    const release = worker.get(ReleaseCommissions);
    expect(await release.execute({ now, referrerId })).toEqual({ released: 1 });
    expect(await commissionOf(other.paymentId)).toMatchObject({ status: 'available' });
  });

  it('524(1) - a que ficou sem a entrada a toma do pagamento quando a última parcela entra', async () => {
    const { paymentId, referrerId } = await withoutReceipt();
    const now = new Date(Date.now() + 31 * DAY);
    const release = worker.get(ReleaseCommissions);
    const receive = (installment: number) =>
      devPaymentEvent({
        app,
        paymentId,
        event: 'installment-received',
        body: { installment },
      }).then((response) => expectStatus(response, 200));
    await receive(1);
    expect(await release.execute({ now, referrerId })).toEqual({ released: 0 });
    await receive(2);
    expect(await release.execute({ now, referrerId })).toEqual({ released: 1 });
    const last = await db.paymentInstallment.findFirstOrThrow({ where: { paymentId, number: 2 } });
    expect(await commissionOf(paymentId)).toMatchObject({
      status: 'available',
      receivedAt: last.receivedAt,
    });
  });

  it('524(1) - a contestação ganha depois da data, sem a parcela recebida, volta a aguardar', async () => {
    const { paymentId } = await withoutReceipt({ availableAt: new Date(Date.now() - DAY) });
    await dispute(paymentId, 'dispute');
    await dispute(paymentId, 'dispute-won');
    expect(await commissionOf(paymentId)).toMatchObject({ status: 'pending' });
  });

  it('RN05 - o pedido do reembolso retém; o estorno confirmado estorna', async () => {
    const { ana, weddingId, paymentId } = await published();
    await request(app.getHttpServer())
      .post(`/v1/weddings/${weddingId}/payments/${paymentId}/refund-request`)
      .set('Cookie', ana.cookie)
      .set('Origin', ORIGIN)
      .send({})
      .expect(202);
    expect(await commissionOf(paymentId)).toMatchObject({ status: 'held' });
    // O job de estorno roda no worker; a confirmação vem pela rota dev.
    const deadline = Date.now() + 10_000;
    while ((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).refundAttempts < 1) {
      if (Date.now() > deadline) throw new Error('Sem a tentativa de estorno.');
      await new Promise((done) => setTimeout(done, 100));
    }
    await dispute(paymentId, 'refund');
    const reversed = await commissionOf(paymentId);
    expect(reversed).toMatchObject({ status: 'reversed' });
    expect(reversed!.reversedAt).not.toBeNull();
    expect(await logActionsOf(paymentId)).toEqual([
      'commission.created',
      'commission.held',
      'commission.reversed',
    ]);
  });

  it('RN06 - a contestação retém; ganha, volta a aguardar; perdida, estorna', async () => {
    const won = await published();
    await dispute(won.paymentId, 'dispute');
    expect(await commissionOf(won.paymentId)).toMatchObject({ status: 'held' });
    await dispute(won.paymentId, 'dispute-won');
    expect(await commissionOf(won.paymentId)).toMatchObject({ status: 'pending' });

    const lost = await published();
    await dispute(lost.paymentId, 'dispute');
    await dispute(lost.paymentId, 'dispute-lost');
    expect(await commissionOf(lost.paymentId)).toMatchObject({ status: 'reversed' });
    expect(await logActionsOf(lost.paymentId)).toEqual([
      'commission.created',
      'commission.held',
      'commission.reversed',
    ]);
  });

  it('RN06 - a comissão bloqueada continua bloqueada na contestação, e também depois de ganha', async () => {
    const { paymentId } = await published({ referrer: 'blocked' });
    await dispute(paymentId, 'dispute');
    expect(await commissionOf(paymentId)).toMatchObject({ status: 'blocked' });
    await dispute(paymentId, 'dispute-won');
    expect(await commissionOf(paymentId)).toMatchObject({
      status: 'blocked',
      blockReason: 'referrer_blocked',
    });
  });

  it('RN06 - a contestação ganha depois da data de liberação devolve a comissão a disponível', async () => {
    const { paymentId } = await published();
    await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
      data: { availableAt: new Date(Date.now() - 2 * DAY) },
    });
    await dispute(paymentId, 'dispute');
    expect(await commissionOf(paymentId)).toMatchObject({ status: 'held' });
    await dispute(paymentId, 'dispute-won');
    expect(await commissionOf(paymentId)).toMatchObject({ status: 'available' });
  });

  it('RN05 - a comissão bloqueada vira estornada no reembolso confirmado', async () => {
    const { ana, weddingId, paymentId } = await published({ referrer: 'blocked' });
    await request(app.getHttpServer())
      .post(`/v1/weddings/${weddingId}/payments/${paymentId}/refund-request`)
      .set('Cookie', ana.cookie)
      .set('Origin', ORIGIN)
      .send({})
      .expect(202);
    // O pedido não retém a bloqueada: ela continua bloqueada até o estorno.
    expect(await commissionOf(paymentId)).toMatchObject({ status: 'blocked' });
    const deadline = Date.now() + 10_000;
    while ((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).refundAttempts < 1) {
      if (Date.now() > deadline) throw new Error('Sem a tentativa de estorno.');
      await new Promise((done) => setTimeout(done, 100));
    }
    await dispute(paymentId, 'refund');
    expect(await commissionOf(paymentId)).toMatchObject({ status: 'reversed' });
  });
});
