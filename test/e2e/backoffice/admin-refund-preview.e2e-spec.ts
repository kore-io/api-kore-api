import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  PAYOUT_LEDGER,
  type PayoutLedger,
} from '@/modules/billing/application/ports/payout-ledger.port';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { LocalGatewayStore } from '@/modules/billing/infrastructure/backoffice/local-gateway/local-gateway.store';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import {
  devPaymentEvent,
  expectStatus,
  payForPublication,
  publishByPayment,
  seedPaidExtension,
} from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';
import { markAccountDeleted } from '../support/factories/deleted-accounts';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
const day = (value: string) => new Date(`${value}T00:00:00Z`);
const iso = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

interface Preview {
  totalCents: number;
  items: { code: string; amountCents: number }[];
  commissions: {
    referrerName: string;
    referrerNameAccountDeleted: boolean;
    totalCents: number;
    paidCents: number;
  }[];
  endDateAfter: string | null;
}

/**
 * A prévia do Reembolsar do Admin (Backoffice - cobrança RN05; decisão 420(1) e
 * (2)): o detalhe diz o que a `apply_payment_refund` e o estorno confirmado
 * fazem de verdade.
 */
describe('Backoffice: a prévia do Reembolsar (decisão 420; banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 2 });
  const endDate = addMonths({ day: eventDate, months: 3 });
  const secondEnd = addMonths({ day: endDate, months: 3 });
  const thirdEnd = addMonths({ day: secondEnd, months: 3 });

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const post = (cookie: string, path: string, body: Record<string, unknown> = {}) =>
    http().post(`/v1/admin${path}`).set('Cookie', cookie).set('Origin', ORIGIN).send(body);
  const detail = async (cookie: string, paymentId: string) =>
    (await http().get(`/v1/admin/payments/${paymentId}`).set('Cookie', cookie).expect(200))
      .body as {
      refundPreview: Preview | null;
      refundBlock: { reason: string; date: string | null } | null;
      mismatch: { receivedCents: number } | null;
    };

  async function referrer(name: string) {
    const seeded = await seedReferrer({ db, kind: 'planner', name });
    return db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
  }

  async function published({ referrerId }: { referrerId?: string } = {}) {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        eventDate: day(eventDate),
        ...(referrerId ? { referrerId, referralSource: 'referral_link' as const } : {}),
      },
    });
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    return { ana, weddingId, paymentId };
  }

  const extension = (
    base: { weddingId: string; ana: { userId: string } },
    periodStart: string,
    periodEnd: string,
  ) =>
    seedPaidExtension({
      db,
      gateway: app.get(LocalGatewayStore),
      weddingId: base.weddingId,
      ownerId: base.ana.userId,
      periodStart,
      periodEnd,
    });

  const commissionFor = (paymentId: string, weddingId: string, referrerId: string) =>
    db.commission.create({
      data: {
        id: uuidV7(),
        paymentId,
        weddingId,
        referrerId,
        baseAmountCents: 8700,
        ratePercent: 20,
        amountCents: 1740,
        status: 'pending',
        availableAt: new Date(),
        receivedAt: new Date(),
      },
    });

  /** A comissão dentro de um repasse com o Pix enviado e sem confirmação. */
  async function inProcessingPayout(commissionId: string, referrerId: string) {
    const pixKey = await db.referrerPixKey.create({
      data: {
        id: uuidV7(),
        referrerId,
        keyType: 'email',
        keyEncrypted: 'cifrado',
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'bru***@kore.local',
        status: 'active',
        confirmedAt: new Date(),
        activeFrom: new Date(),
      },
    });
    const payout = await db.payout.create({
      data: {
        id: uuidV7(),
        referrerId,
        amountCents: 5000,
        status: 'processing',
        pixKeyId: pixKey.id,
        pixKeyMasked: pixKey.keyMasked,
        externalRef: randomUUID(),
        idempotencyKey: randomUUID(),
        requestedAt: new Date(),
        processingAt: new Date(),
      },
    });
    await db.commission.update({
      where: { id: commissionId },
      data: { status: 'available', payoutId: payout.id },
    });
    return payout.id;
  }

  it('Conta RN11 - a prévia marca a comissão de quem teve a conta excluída', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const juliana = await referrer('Juliana Prado');
    const base = await published({ referrerId: juliana.id });
    await markAccountDeleted({ db, userId: juliana.userId });

    const { refundPreview } = await detail(admin.cookie, base.paymentId);

    expect(refundPreview?.commissions).toMatchObject([{ referrerNameAccountDeleted: true }]);
  });

  it('RN05 (decisões 420(1) e 422(5)) - a publicação: a prévia leva as extensões pagas, deixa a contestada, soma as comissões por indicador, e bate com o efeito', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const juliana = await referrer('Juliana Prado');
    const bruno = await referrer('Bruno Alves');
    const base = await published({ referrerId: juliana.id });
    const first = await extension(base, endDate, secondEnd);
    const second = await extension(base, secondEnd, thirdEnd);
    const contested = await extension(base, thirdEnd, addMonths({ day: thirdEnd, months: 3 }));
    await db.payment.update({
      where: { id: contested },
      data: { status: 'disputed', disputedAt: new Date() },
    });
    // O casamento foi reatribuído: as extensões rendem comissão a outro indicador.
    const julianaCommission = await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId: base.paymentId, installmentNumber: 1 } },
      data: { status: 'paid', paidAt: new Date() },
    });
    await commissionFor(first, base.weddingId, bruno.id);
    const sending = await commissionFor(second, base.weddingId, bruno.id);
    const payoutId = await inProcessingPayout(sending.id, bruno.id);

    const { refundPreview, refundBlock } = await detail(admin.cookie, base.paymentId);
    expect(refundBlock).toBeNull();
    const payments = await db.payment.findMany({
      where: { id: { in: [base.paymentId, first, second] } },
      orderBy: { periodStart: 'asc' },
    });
    expect(refundPreview).toEqual({
      totalCents: payments.reduce((sum, p) => sum + p.amountCents, 0),
      items: payments.map((p) => ({
        code: `P-${String(p.shortCode).padStart(4, '0')}`,
        kind: p.kind,
        monthsCovered: p.monthsCovered,
        method: p.method,
        amountCents: p.amountCents,
      })),
      commissions: [
        {
          referrerName: 'Bruno Alves',
          referrerNameAccountDeleted: false,
          totalCents: 3480,
          paidCents: 1740,
        },
        {
          referrerName: 'Juliana Prado',
          referrerNameAccountDeleted: false,
          totalCents: julianaCommission.amountCents,
          paidCents: julianaCommission.amountCents,
        },
      ],
      endDateAfter: null,
    });

    // O efeito: os mesmos pagamentos vão ao estorno, e a contestada fica.
    const response = await post(admin.cookie, `/payments/${base.paymentId}/refund`).expect(202);
    expect(response.body.refundsPaymentIds).toEqual(payments.map((p) => p.id));
    expect((await db.payment.findUniqueOrThrow({ where: { id: contested } })).status).toBe(
      'disputed',
    );
    expect((await db.wedding.findUniqueOrThrow({ where: { id: base.weddingId } })).status).toBe(
      'draft',
    );
    for (const { id } of payments)
      expectStatus(await devPaymentEvent({ app, paymentId: id, event: 'refund' }), 200);
    // O Pix em processamento confirma: nasce o ajuste (Comissões RN05).
    await app
      .get(BackofficeTransaction)
      .run(() =>
        app
          .get<PayoutLedger>(PAYOUT_LEDGER)
          .markPaid({ payoutId, transferId: randomUUID(), now: new Date() }),
      );
    for (const line of refundPreview!.commissions) {
      const referrerId = line.referrerName === 'Bruno Alves' ? bruno.id : juliana.id;
      const reversed = await db.commission.findMany({
        where: { referrerId, weddingId: base.weddingId, status: 'reversed' },
      });
      const adjustments = await db.commissionAdjustment.findMany({ where: { referrerId } });
      const adjusted = -adjustments.reduce((sum, a) => sum + a.amountCents, 0);
      expect(adjusted).toBe(line.paidCents);
      expect(adjusted + reversed.reduce((sum, c) => sum + c.amountCents, 0)).toBe(line.totalCents);
    }
  });

  it('RN05 (decisão 420(1)) - a extensão: a data para onde a saída do ar volta é a do efeito, também quando o casal antecipou depois', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    for (const advanced of [false, true]) {
      const base = await published();
      const paymentId = await extension(base, endDate, secondEnd);
      const earlier = addMonths({ day: eventDate, months: 1 });
      if (advanced)
        await db.wedding.update({ where: { id: base.weddingId }, data: { endDate: day(earlier) } });
      const { refundPreview } = await detail(admin.cookie, paymentId);
      expect(refundPreview).toMatchObject({
        totalCents: 8700,
        items: [expect.objectContaining({ kind: 'extension', amountCents: 8700 })],
        commissions: [],
        endDateAfter: advanced ? earlier : endDate,
      });
      await post(admin.cookie, `/payments/${paymentId}/refund`).expect(202);
      const wedding = await db.wedding.findUniqueOrThrow({ where: { id: base.weddingId } });
      expect(iso(wedding.endDate)).toBe(refundPreview!.endDateAfter);
    }
  });

  it('RN03 e RN05 (decisão 420(2)) - o botão desabilitado: extensão mais recente, cortesia depois (que fala mais alto), contestação e pedido feito, cada um com a recusa da rota', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const base = await published();
    const first = await extension(base, endDate, secondEnd);
    const second = await extension(base, secondEnd, thirdEnd);
    const refused = async (paymentId: string) =>
      (await post(admin.cookie, `/payments/${paymentId}/refund`).expect(409)).body.error as string;

    expect(await detail(admin.cookie, first)).toMatchObject({
      refundPreview: null,
      refundBlock: { reason: 'not_last_extension', date: null },
    });
    expect(await refused(first)).toBe('REFUND_NOT_LAST_EXTENSION');
    await post(admin.cookie, `/weddings/${base.weddingId}/courtesy`, {
      months: 1,
      reason: 'Compensação do bloqueio.',
    }).expect(200);
    for (const id of [first, second]) {
      expect((await detail(admin.cookie, id)).refundBlock).toEqual({
        reason: 'later_courtesy',
        date: null,
      });
      expect(await refused(id)).toBe('REFUND_NOT_LAST_EXTENSION');
    }

    await db.payment.update({
      where: { id: second },
      data: { status: 'disputed', disputedAt: new Date(), disputeDeadline: day(eventDate) },
    });
    expect(await detail(admin.cookie, second)).toMatchObject({
      refundPreview: null,
      refundBlock: { reason: 'disputed', date: eventDate },
    });
    expect(await refused(second)).toBe('PAYMENT_DISPUTED');

    // A publicação segue reembolsável, e leva só a extensão paga.
    expect((await detail(admin.cookie, base.paymentId)).refundPreview?.items).toHaveLength(2);
    await post(admin.cookie, `/payments/${base.paymentId}/refund`).expect(202);
    const requested = await db.payment.findUniqueOrThrow({ where: { id: base.paymentId } });
    expect(await detail(admin.cookie, base.paymentId)).toMatchObject({
      refundPreview: null,
      refundBlock: {
        reason: 'already_requested',
        date: localDate({ at: requested.refundRequestedAt!, timezone: 'America/Sao_Paulo' }),
      },
    });
    expect(await refused(base.paymentId)).toBe('REFUND_ALREADY_REQUESTED');
    expectStatus(await devPaymentEvent({ app, paymentId: base.paymentId, event: 'refund' }), 200);
    expect(await detail(admin.cookie, base.paymentId)).toMatchObject({
      refundPreview: null,
      refundBlock: null,
      mismatch: null,
    });
  });

  it('RN05 (decisão 427) - valor diferente no gateway: o maior aplicado e o menor que o Admin aplicou mostram o recebido', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    for (const difference of [500, -500]) {
      const ana = await signedInUser({ app });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      await db.wedding.update({ where: { id: weddingId }, data: { eventDate: day(eventDate) } });
      const created = expectStatus(
        await payForPublication({ app, cookie: ana.cookie, weddingId, endDate }),
        201,
      );
      const paymentId = created.body.paymentId as string;
      const { amountCents } = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
      const received = amountCents + difference;
      expectStatus(
        await devPaymentEvent({
          app,
          paymentId,
          event: 'confirm',
          body: { amountCents: received },
        }),
        200,
      );
      if (difference < 0) {
        expect((await detail(admin.cookie, paymentId)).mismatch).toEqual({
          receivedCents: received,
        });
        await post(admin.cookie, `/payments/${paymentId}/apply`, {
          reason: 'Diferença aceita pelo Kore.',
        }).expect(200);
      }
      expect(await detail(admin.cookie, paymentId)).toMatchObject({
        mismatch: null,
        refundBlock: null,
        refundPreview: {
          totalCents: received,
          items: [expect.objectContaining({ amountCents: received })],
        },
      });
    }
  });
});
