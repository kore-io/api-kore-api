import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import { splitCommission } from '../support/factories/commissions';
import { publishByPayment } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';
import { createTestApp } from '../support/harness/create-test-app';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';

const DAY = 86_400_000;

/**
 * Um pagamento em 12x nas leituras (decisões 521 e 524): uma linha por pagamento, com as doze
 * partes somadas, e nunca doze vezes o mesmo valor.
 */
describe('A comissão em 12 partes em cada leitura (decisão 524; banco real)', () => {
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

  const read = async (cookie: string, path: string) =>
    (await request(app.getHttpServer()).get(`/v1${path}`).set('Cookie', cookie).expect(200))
      .body as Record<string, never>;

  /** 2 disponíveis, 1 atrasada e 9 por vir; ou 2 já pagas num repasse, com o estorno. */
  async function scene({ reversed = false } = {}) {
    const juliana = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const { id: referrerId } = await db.referrer.findUniqueOrThrow({
      where: { userId: juliana.userId },
    });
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
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const now = Date.now();
    const total = (await db.commission.findFirstOrThrow({ where: { paymentId } })).amountCents;
    const parts = await splitCommission({
      db,
      paymentId,
      parts: Array.from({ length: 12 }, (_, index) =>
        index < 2
          ? {
              status: reversed ? 'paid' : 'available',
              receivedAt: new Date(now - DAY),
              availableAt: new Date(now - DAY),
            }
          : {
              status: reversed ? 'reversed' : 'pending',
              receivedAt: null,
              reversedAt: reversed ? new Date(now) : null,
              availableAt: new Date(now + (index === 2 ? -2 : index) * DAY),
            },
      ),
    });
    if (reversed)
      await db.commissionAdjustment.createMany({
        data: parts.slice(0, 2).map((part) => ({
          id: uuidV7(),
          referrerId,
          commissionId: part.id,
          amountCents: -part.amountCents,
          reason: 'refund' as const,
        })),
      });
    return {
      cookie: await openSession({ app, userId: juliana.userId }),
      referrerId,
      weddingId,
      paymentId,
      total,
      parts,
      each: parts[0].amountCents,
    };
  }

  it('cerimonialista: por pagamento, por casamento, o resumo e a coluna do link', async () => {
    const { cookie, total, each, parts } = await scene();
    const next = parts[3].availableAt;
    const summary = {
      total: 12,
      received: 2,
      availableCents: 2 * each,
      pendingCents: total - 2 * each,
      inPayoutCents: 0,
      paidCents: 0,
      nextReleaseAt: next.toISOString(),
      late: true,
    };
    const payments = await read(cookie, '/me/referrer/commissions');
    expect(payments).toMatchObject({
      total: 1,
      balances: {
        availableCents: 2 * each,
        pendingCents: total - 2 * each,
        nextReleaseAt: localDate({ at: next, timezone: 'America/Sao_Paulo' }),
        late: true,
      },
      items: [{ commissionId: parts[0].id, amountCents: total, status: 'pending', parts: summary }],
    });
    const weddings = await read(cookie, '/me/referrer/commissions?view=wedding');
    expect(weddings).toMatchObject({
      total: 1,
      items: [{ paymentsCount: 1, totalCents: total, late: true }],
    });
    expect((weddings.items as { releaseDates: string[] }[])[0].releaseDates).toHaveLength(9);
    expect(await read(cookie, '/me/referrer')).toMatchObject({
      balances: { availableCents: 2 * each, pendingCents: total - 2 * each },
    });
    expect(await read(cookie, '/me/referrer/weddings')).toEqual([
      expect.objectContaining({
        commission: {
          totalCents: total,
          byStatus: [
            { status: 'available', amountCents: 2 * each },
            { status: 'pending', amountCents: total - 2 * each },
          ],
        },
      }),
    ]);
  });

  it('excluir a conta: o saldo soma as partes uma vez, e a atrasada deixa a previsão sem data', async () => {
    const { cookie, total, each, parts } = await scene();
    const preview = () => read(cookie, '/me/deletion-preview');
    expect((await preview()).payout).toMatchObject({
      balanceCents: total,
      pendingCents: total - 2 * each,
      expectedDate: null,
      noDateReason: 'late',
      installmentsCents: total - 2 * each,
      twoPayouts: true,
      firstPayoutWaits: false,
    });
    await db.commission.update({
      where: { id: parts[2].id },
      data: { availableAt: new Date(Date.now() + DAY) },
    });
    expect((await preview()).payout).toMatchObject({
      balanceCents: total,
      expectedDate: expect.any(String),
      noDateReason: null,
    });
    // 526(2): com mais de um motivo, o bloqueio vence; 526(3): a retida e a bloqueada seguram
    // também o primeiro repasse.
    await db.commission.update({
      where: { id: parts[11].id },
      data: { status: 'blocked', blockReason: 'admin' },
    });
    await db.commission.update({ where: { id: parts[2].id }, data: { status: 'held' } });
    expect((await preview()).payout).toMatchObject({
      expectedDate: null,
      noDateReason: 'blocked',
      twoPayouts: true,
      firstPayoutWaits: true,
    });
  });

  it('excluir a conta: a prévia só promete o primeiro repasse que a função do encerramento cria', async () => {
    const { cookie, referrerId, total, each, parts } = await scene();
    const payout = async () =>
      (await read(cookie, '/me/deletion-preview')).payout as Record<string, unknown>;
    // A disponível de amanhã, pelo dia de Brasília, ainda não conta para o primeiro repasse.
    const first = { where: { id: { in: [parts[0].id, parts[1].id] } } };
    await db.commission.updateMany({
      ...first,
      data: { availableAt: new Date(Date.now() + DAY) },
    });
    expect(await payout()).toMatchObject({ balanceCents: total, twoPayouts: false });
    await db.commission.updateMany({
      ...first,
      data: { availableAt: new Date(Date.now() - DAY) },
    });
    expect(await payout()).toMatchObject({ balanceCents: total, twoPayouts: true });
    // O desconto que consome o disponível: um repasse só, no fim.
    await db.commissionAdjustment.create({
      data: { referrerId, amountCents: -2 * each, reason: 'manual' },
    });
    expect(await payout()).toMatchObject({
      balanceCents: total - 2 * each,
      installmentsCents: total - 2 * each,
      twoPayouts: false,
      firstPayoutWaits: false,
    });
  });

  it('Admin: o pagamento, o casamento e o extrato mostram a comissão inteira', async () => {
    const { referrerId, weddingId, paymentId, total, parts } = await scene();
    const { cookie } = await staffUser({ app, role: 'admin' });
    const commission = {
      amountCents: total,
      status: 'pending',
      parts: expect.objectContaining({ total: 12, received: 2, late: true }),
    };
    expect(await read(cookie, `/admin/payments/${paymentId}`)).toMatchObject({ commission });
    expect(await read(cookie, `/admin/weddings/${weddingId}?tab=billing`)).toMatchObject({
      billing: { payments: [{ commission }] },
    });
    expect(await read(cookie, `/admin/referrers/${referrerId}?tab=commissions`)).toMatchObject({
      statement: { total: 1, items: [{ kind: 'commission', id: parts[0].id, ...commission }] },
    });
  });

  it('estornado com duas partes já pagas: uma linha da comissão e um ajuste só', async () => {
    const { cookie, referrerId, each, parts } = await scene({ reversed: true });
    const own = await read(cookie, '/me/referrer/commissions');
    expect(own).toMatchObject({ total: 2 });
    expect(own.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'adjustment', amountCents: -2 * each }),
        expect.objectContaining({ kind: 'commission', status: 'reversed' }),
      ]),
    );
    const admin = await staffUser({ app, role: 'admin' });
    const { statement } = await read(
      admin.cookie,
      `/admin/referrers/${referrerId}?tab=commissions`,
    );
    expect(statement).toMatchObject({ total: 2 });
    expect((statement as { items: unknown[] }).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'adjustment',
          amountCents: -2 * each,
          commissionId: parts[0].id,
        }),
        expect.objectContaining({ kind: 'commission', status: 'reversed' }),
      ]),
    );
  });

  it('524 - partes estornadas em repasses diferentes: um ajuste por repasse, e os manuais não se juntam', async () => {
    const { cookie, referrerId, each, parts } = await scene({ reversed: true });
    const pixKey = await db.referrerPixKey.create({
      data: {
        id: uuidV7(),
        referrerId,
        keyType: 'email',
        keyEncrypted: 'x',
        keyHash: `hash-${uuidV7()}`,
        keyMasked: 'jul***@kore.local',
        status: 'active',
      },
    });
    const payout = await db.payout.create({
      data: {
        id: uuidV7(),
        referrerId,
        amountCents: 5000,
        status: 'paid',
        pixKeyId: pixKey.id,
        pixKeyMasked: pixKey.keyMasked,
        externalRef: uuidV7(),
        idempotencyKey: uuidV7(),
        requestedAt: new Date(),
        paidAt: new Date(),
      },
    });
    await db.commissionAdjustment.updateMany({
      where: { commissionId: parts[0].id },
      data: { payoutId: payout.id },
    });
    await db.commissionAdjustment.createMany({
      data: [-100, -200].map((amountCents) => ({
        id: uuidV7(),
        referrerId,
        amountCents,
        reason: 'manual' as const,
      })),
    });
    const amounts = (items: unknown) =>
      (items as { kind: string; amountCents: number }[])
        .filter(({ kind }) => kind === 'adjustment')
        .map(({ amountCents }) => amountCents)
        .sort((a, b) => a - b);
    const expected = [-each, -each, -200, -100].sort((a, b) => a - b);

    expect(amounts((await read(cookie, '/me/referrer/commissions')).items)).toEqual(expected);
    const admin = await staffUser({ app, role: 'admin' });
    const { statement } = await read(
      admin.cookie,
      `/admin/referrers/${referrerId}?tab=commissions`,
    );
    expect(amounts((statement as { items: unknown }).items)).toEqual(expected);
  });
});
