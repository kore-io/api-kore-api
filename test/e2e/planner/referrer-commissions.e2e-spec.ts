import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { Prisma, RefundOrigin } from '@/generated/prisma/client';
import { ReleaseCommissions } from '@/modules/billing/application/payouts/release-commissions.use-case';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import {
  devPaymentEvent,
  expectStatus,
  payForPublication,
  publishByPayment,
} from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { openSession, signedInUser } from '../support/harness/sessions';
import { writeBetweenReads } from '../support/harness/write-between-reads';
import { seedWedding } from '../support/factories/weddings';

const day = (value: string) => new Date(`${value}T00:00:00Z`);

/**
 * A leitura das comissões pela indicadora (Comissões do indicador RN02, RN07,
 * RN08 e RN10): a tela Comissões, o Resumo de Meus casamentos e a coluna do
 * Link de indicação.
 */
describe('Comissões: a leitura da indicadora (Comissões RN07, RN08 e RN10; banco real)', () => {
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

  /** Juliana indicou Ana pelo link e colabora no casamento (ou não). */
  async function referred(juliana: { userId: string }, { collaborates = true } = {}) {
    const ana = await signedInUser({ app });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: juliana.userId } });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: collaborates ? [juliana.userId] : [],
    });
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        eventDate: day(eventDate),
        referrerId: referrer.id,
        referralSource: 'referral_link',
      },
    });
    return { ana, weddingId, referrerId: referrer.id };
  }

  async function planner() {
    const juliana = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    return { ...juliana, cookie: await openSession({ app, userId: juliana.userId }) };
  }

  it('RN02, RN07 e RN10 - os saldos, a comissão por pagamento e por casamento, sem dado do pagador', async () => {
    const juliana = await planner();
    const { ana, weddingId, referrerId } = await referred(juliana);
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const commission = await db.commission.findUniqueOrThrow({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
    });

    const before = await http()
      .get('/v1/me/referrer/commissions')
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(before.body.balances).toEqual({
      availableCents: 0,
      pendingCents: commission.amountCents,
      receivedCents: 0,
      inPayoutCents: 0,
      adjustmentsCents: 0,
      paidPayouts: 0,
      nextReleaseAt: localDate({ at: commission.availableAt, timezone: 'America/Sao_Paulo' }),
      late: false,
    });
    // Contrato de API (decisão 275): view=payment por padrão, paginado.
    expect(before.body).toMatchObject({ view: 'payment', page: 1, pageSize: 50, total: 1 });
    expect(before.body.items).toEqual([
      {
        kind: 'commission',
        commissionId: commission.id,
        weddingId,
        coupleNames: 'Ana & Marcos',
        weddingPurged: false,
        clickable: true,
        paymentKind: 'publication',
        baseAmountCents: commission.baseAmountCents,
        amountCents: commission.amountCents,
        ratePercent: 20,
        status: 'pending',
        blockReason: null,
        holdReason: null,
        parts: {
          total: 1,
          received: 1,
          pendingCents: commission.amountCents,
          availableCents: 0,
          inPayoutCents: 0,
          paidCents: 0,
          nextReleaseAt: commission.availableAt.toISOString(),
          late: false,
        },
        availableAt: commission.availableAt.toISOString(),
        paidAt: null,
        createdAt: commission.createdAt.toISOString(),
      },
    ]);
    expect(JSON.stringify(before.body)).not.toMatch(/payer|taxId|Beatriz/i);
    const byWedding = await http()
      .get('/v1/me/referrer/commissions')
      .query({ view: 'wedding' })
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(byWedding.body).toMatchObject({ view: 'wedding', total: 1 });
    expect(byWedding.body.items).toEqual([
      {
        weddingId,
        coupleNames: 'Ana & Marcos',
        weddingPurged: false,
        clickable: true,
        referralSource: 'referral_link',
        paymentsCount: 1,
        pendingCents: commission.amountCents,
        availableCents: 0,
        receivedCents: 0,
        totalCents: commission.amountCents,
        releaseDates: [commission.availableAt.toISOString()],
        late: false,
      },
    ]);
    // O resumo da indicadora traz o percentual e os mesmos saldos, sem as legendas (346(2)).
    const me = await http().get('/v1/me/referrer').set('Cookie', juliana.cookie).expect(200);
    const { adjustmentsCents, paidPayouts, nextReleaseAt, late, ...saldos } = before.body.balances;
    expect(me.body.balances).not.toHaveProperty('nextReleaseAt');
    expect(nextReleaseAt).toEqual(expect.any(String));
    expect(late).toBe(false);
    expect([adjustmentsCents, paidPayouts]).toEqual([0, 0]);
    expect(me.body).toMatchObject({ ratePercent: 20 });
    expect(me.body.balances).toEqual(saldos);

    await worker.get(ReleaseCommissions).execute({
      now: new Date(commission.availableAt.getTime() + 60_000),
      referrerId,
    });
    const after = await http()
      .get('/v1/me/referrer/commissions')
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(after.body.balances).toMatchObject({
      availableCents: commission.amountCents,
      pendingCents: 0,
      nextReleaseAt: null,
    });
  });

  it('RN08 e decisão 349 - a próxima liberação é o dia, em Brasília, da pending que libera primeiro', async () => {
    const juliana = await planner();
    const first = await referred(juliana);
    const second = await referred(juliana);
    const { paymentId: firstPayment } = await publishByPayment({
      app,
      cookie: first.ana.cookie,
      weddingId: first.weddingId,
      endDate,
    });
    const { paymentId: secondPayment } = await publishByPayment({
      app,
      cookie: second.ana.cookie,
      weddingId: second.weddingId,
      endDate,
    });
    // 02:30 UTC do dia 10 ainda é dia 09 em Brasília (o teste roda em TZ=UTC).
    const soon = new Date('2099-09-10T02:30:00Z');
    const later = new Date('2099-10-20T15:00:00Z');
    await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId: secondPayment, installmentNumber: 1 } },
      data: { availableAt: soon },
    });
    await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId: firstPayment, installmentNumber: 1 } },
      data: { availableAt: later },
    });
    const read = async () => {
      const { body } = await http()
        .get('/v1/me/referrer/commissions')
        .query({ view: 'wedding' })
        .set('Cookie', juliana.cookie)
        .expect(200);
      return (body as { balances: { nextReleaseAt: string | null } }).balances.nextReleaseAt;
    };
    expect(await read()).toBe('2099-09-09');

    // Liberada a primeira (relógio injetado), a próxima é a outra.
    await worker.get(ReleaseCommissions).execute({
      now: new Date(soon.getTime() + 60_000),
      referrerId: first.referrerId,
    });
    expect(await read()).toBe('2099-10-20');

    // A pending bloqueada não libera: não conta.
    await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId: firstPayment, installmentNumber: 1 } },
      data: { status: 'blocked', blockReason: 'admin' },
    });
    expect(await read()).toBeNull();
  });

  it('RN07 e RN10 - sem colaborar, a linha não abre; casamento apagado, sem nome', async () => {
    const juliana = await planner();
    const { ana, weddingId } = await referred(juliana, { collaborates: false });
    await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const closed = await http()
      .get('/v1/me/referrer/commissions')
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(closed.body.items[0]).toMatchObject({
      weddingId: null,
      clickable: false,
      coupleNames: 'Ana & Marcos',
    });

    await db.wedding.update({
      where: { id: weddingId },
      data: {
        status: 'purged',
        purgedAt: new Date(),
        endDate: null,
        paidThrough: null,
        publicationSource: null,
      },
    });
    const purged = await http()
      .get('/v1/me/referrer/commissions')
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(purged.body.items[0]).toMatchObject({
      weddingPurged: true,
      coupleNames: null,
      weddingId: null,
    });
  });

  it('RN08 (decisões 316(15) e 338(11)) - Meus casamentos: o filtro Rascunho deixa de fora o aguardando pagamento', async () => {
    const juliana = await planner();
    const { ana, weddingId: awaitingId } = await referred(juliana);
    const { weddingId: draftId } = await referred(juliana);
    expectStatus(
      await payForPublication({
        app,
        cookie: ana.cookie,
        weddingId: awaitingId,
        endDate,
        method: 'pix',
      }),
      201,
    );
    const ids = async (status: string) =>
      (
        (
          await http()
            .get('/v1/me/weddings')
            .query({ status })
            .set('Cookie', juliana.cookie)
            .expect(200)
        ).body.weddings as { weddingId: string; status: string }[]
      ).map((item) => item.weddingId);
    expect(await ids('draft')).toEqual([draftId]);
    expect(await ids('awaiting_payment')).toEqual([awaitingId]);
    // Os dois seguem com o status draft na lista sem filtro.
    const all = await http().get('/v1/me/weddings').set('Cookie', juliana.cookie).expect(200);
    expect(
      (all.body.weddings as { weddingId: string; status: string }[])
        .filter((item) => [awaitingId, draftId].includes(item.weddingId))
        .map((item) => item.status),
    ).toEqual(['draft', 'draft']);
  });

  it('RN08 - Meus casamentos: Aguardando pagamento e Comissão disponível no Resumo; o item marcado', async () => {
    const juliana = await planner();
    const { ana, weddingId } = await referred(juliana);
    expectStatus(
      await payForPublication({ app, cookie: ana.cookie, weddingId, endDate, method: 'pix' }),
      201,
    );
    const mine = await http().get('/v1/me/weddings').set('Cookie', juliana.cookie).expect(200);
    expect(mine.body.summary).toMatchObject({ awaitingPayment: 1, commissionAvailableCents: 0 });
    expect(
      (mine.body.weddings as { weddingId: string; awaitingPayment: boolean }[]).find(
        (item) => item.weddingId === weddingId,
      ),
    ).toMatchObject({ awaitingPayment: true, status: 'draft' });
    const detail = await http()
      .get(`/v1/me/weddings/${weddingId}`)
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(detail.body.awaitingPayment).toBe(true);
    // O filtro aceita awaiting_payment (Contrato de API; decisão 275): só a lista muda.
    const filtered = await http()
      .get('/v1/me/weddings')
      .query({ status: 'awaiting_payment' })
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(
      (filtered.body.weddings as { weddingId: string }[]).map((item) => item.weddingId),
    ).toEqual([weddingId]);
    expect(filtered.body.summary).toEqual(mine.body.summary);
    const published = await http()
      .get('/v1/me/weddings')
      .query({ status: 'published' })
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(published.body.weddings).toEqual([]);
    await http()
      .get('/v1/me/weddings')
      .query({ status: 'unknown' })
      .set('Cookie', juliana.cookie)
      .expect(400);
  });

  it('RN08 - a coluna Comissão do Link de indicação: a soma por estado; sem pagamento, nula', async () => {
    const juliana = await planner();
    const paid = await referred(juliana);
    const { paymentId } = await publishByPayment({
      app,
      cookie: paid.ana.cookie,
      weddingId: paid.weddingId,
      endDate,
    });
    const unpaid = await referred(juliana);
    const commission = await db.commission.findUniqueOrThrow({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
    });

    const link = await http()
      .get('/v1/me/referrer/weddings')
      .set('Cookie', juliana.cookie)
      .expect(200);
    const byId = new Map(
      (link.body as { weddingId: string; commission: unknown }[]).map((row) => [
        row.weddingId,
        row.commission,
      ]),
    );
    expect(byId.get(paid.weddingId)).toEqual({
      totalCents: commission.amountCents,
      byStatus: [{ status: 'pending', amountCents: commission.amountCents }],
    });
    expect(byId.get(unpaid.weddingId)).toBeNull();
  });

  it('Link de indicação, Status (decisão 364(2)) - o casal com o Pix da publicação pendente sai com awaitingPayment, colaborando ou não; os outros, false', async () => {
    const juliana = await planner();
    const colabora = await referred(juliana);
    const soLink = await referred(juliana, { collaborates: false });
    const semPix = await referred(juliana);
    for (const { ana, weddingId } of [colabora, soLink]) {
      expectStatus(
        await payForPublication({ app, cookie: ana.cookie, weddingId, endDate, method: 'pix' }),
        201,
      );
    }

    const link = await http()
      .get('/v1/me/referrer/weddings')
      .set('Cookie', juliana.cookie)
      .expect(200);
    const rows = link.body as {
      weddingId: string | null;
      clickable: boolean;
      status: string;
      awaitingPayment: boolean;
    }[];
    expect(rows).toHaveLength(3);
    // O único sem id é o só do link (RN05): o booleano sai mesmo sem o vínculo.
    expect(rows.find((row) => row.weddingId === null)).toMatchObject({
      clickable: false,
      status: 'draft',
      awaitingPayment: true,
    });
    expect(rows.find((row) => row.weddingId === colabora.weddingId)).toMatchObject({
      status: 'draft',
      awaitingPayment: true,
    });
    expect(rows.find((row) => row.weddingId === semPix.weddingId)?.awaitingPayment).toBe(false);
    // O mesmo booleano de Meus casamentos.
    const mine = await http().get('/v1/me/weddings').set('Cookie', juliana.cookie).expect(200);
    expect(
      (mine.body.weddings as { weddingId: string; awaitingPayment: boolean }[])
        .filter((item) => [colabora.weddingId, semPix.weddingId].includes(item.weddingId))
        .map((item) => [item.weddingId, item.awaitingPayment]),
    ).toEqual(
      expect.arrayContaining([
        [colabora.weddingId, true],
        [semPix.weddingId, false],
      ]),
    );
    // Sem valores: nenhum dado do pagamento além do booleano.
    expect(Object.keys(rows[0]).sort()).toEqual([
      'awaitingPayment',
      'clickable',
      'commission',
      'createdAt',
      'partnerNames',
      'status',
      'weddingId',
    ]);
  });

  it('RN05 e decisão 444(4) - a comissão retida traz o motivo da retenção: reembolso pedido ou contestação; as outras, nulo', async () => {
    const juliana = await planner();
    const published = async () => {
      const wedding = await referred(juliana);
      const { paymentId } = await publishByPayment({
        app,
        cookie: wedding.ana.cookie,
        weddingId: wedding.weddingId,
        endDate,
      });
      return (
        await db.commission.findUniqueOrThrow({
          where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
        })
      ).id;
    };
    const [refunded, disputed, open] = [await published(), await published(), await published()];
    const hold = async (commissionId: string, payment: Prisma.PaymentUpdateInput) => {
      const commission = await db.commission.update({
        where: { id: commissionId },
        data: { status: 'held' },
      });
      await db.payment.update({ where: { id: commission.paymentId }, data: payment });
    };
    await hold(refunded, {
      status: 'refund_requested',
      refundOrigin: 'couple',
      refundRequestedAt: new Date(),
    });
    await hold(disputed, {
      status: 'disputed',
      disputedAt: new Date(),
      disputeDeadline: new Date('2099-01-01'),
    });

    const { items } = (
      await http().get('/v1/me/referrer/commissions').set('Cookie', juliana.cookie).expect(200)
    ).body as { items: { commissionId: string; status: string; holdReason: string | null }[] };
    const row = (id: string) => items.find(({ commissionId }) => commissionId === id);
    expect(row(refunded)).toMatchObject({ status: 'held', holdReason: 'refund' });
    expect(row(disputed)).toMatchObject({ status: 'held', holdReason: 'dispute' });
    expect(row(open)).toMatchObject({ holdReason: null });
  });

  it('RN05 e decisão 447(1) - a comissão ainda retida com o pagamento já estornado traz o motivo: contestação perdida é dispute; as outras origens, refund', async () => {
    const juliana = await planner();
    // O caso real: a comissão num repasse em processamento fica retida quando o
    // pagamento vira refunded, até o Pix terminar.
    const heldAndRefunded = async (refundOrigin: RefundOrigin) => {
      const { ana, weddingId } = await referred(juliana);
      const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
      const commission = await db.commission.update({
        where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
        data: { status: 'held' },
      });
      await db.payment.update({
        where: { id: paymentId },
        data: { status: 'refunded', refundOrigin, refundedAt: new Date() },
      });
      return { commissionId: commission.id, refundOrigin };
    };
    const expected: [RefundOrigin, 'refund' | 'dispute'][] = [
      ['chargeback', 'dispute'],
      ['couple', 'refund'],
      ['admin', 'refund'],
      ['automatic', 'refund'],
      ['manual', 'refund'],
    ];
    const held: { commissionId: string; refundOrigin: RefundOrigin }[] = [];
    for (const [origin] of expected) held.push(await heldAndRefunded(origin));

    const { items } = (
      await http().get('/v1/me/referrer/commissions').set('Cookie', juliana.cookie).expect(200)
    ).body as { items: { commissionId: string; status: string; holdReason: string | null }[] };
    expect(
      held.map(({ commissionId, refundOrigin }) => {
        const row = items.find((item) => item.commissionId === commissionId);
        return [refundOrigin, row?.status, row?.holdReason];
      }),
    ).toEqual(expected.map(([origin, reason]) => [origin, 'held', reason]));
  });

  it('RN07 (decisão 275) - os ajustes saem na aba Por pagamento, em linha própria, com o repasse em que entraram; o bloqueio traz o motivo; a página', async () => {
    const juliana = await planner();
    const { ana, weddingId, referrerId } = await referred(juliana);
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const commission = await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
      data: { status: 'blocked', blockReason: 'admin' },
    });
    const adjustment = await db.commissionAdjustment.create({
      data: { id: uuidV7(), referrerId, amountCents: -1_000, reason: 'manual', note: 'Teste' },
    });

    const list = await http()
      .get('/v1/me/referrer/commissions')
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(list.body.total).toBe(2);
    // O mais novo primeiro: o ajuste, depois a comissão.
    expect(list.body.items).toEqual([
      {
        kind: 'adjustment',
        adjustmentId: adjustment.id,
        coupleNames: null,
        weddingPurged: false,
        amountCents: -1_000,
        reason: 'manual',
        createdAt: adjustment.createdAt.toISOString(),
        payoutStatus: null,
      },
      expect.objectContaining({
        kind: 'commission',
        commissionId: commission.id,
        status: 'blocked',
        blockReason: 'admin',
      }),
    ]);
    const second = await http()
      .get('/v1/me/referrer/commissions')
      .query({ page: 2 })
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(second.body).toMatchObject({ page: 2, total: 2, items: [] });
    await http()
      .get('/v1/me/referrer/commissions')
      .query({ view: 'other' })
      .set('Cookie', juliana.cookie)
      .expect(400);
  });

  /** Os repasses da indicadora, com a chave Pix ativa que eles levam. */
  async function payoutsOf(referrerId: string) {
    const key = await db.referrerPixKey.create({
      data: {
        id: uuidV7(),
        referrerId,
        keyType: 'email',
        keyEncrypted: 'cifrado',
        keyHash: `hash-${uuidV7()}`,
        keyMasked: 'jul***@prado.com.br',
        status: 'active',
        confirmedAt: new Date(),
        activeFrom: new Date(),
      },
    });
    return (status: 'paid' | 'requested') =>
      db.payout.create({
        data: {
          id: uuidV7(),
          referrerId,
          amountCents: 5_000,
          status,
          pixKeyId: key.id,
          pixKeyMasked: key.keyMasked,
          externalRef: `payout-${uuidV7()}`,
          idempotencyKey: uuidV7(),
          requestedAt: new Date(),
          paidAt: status === 'paid' ? new Date() : null,
        },
      });
  }

  it.each([
    {
      path: '/v1/me/referrer/commissions',
      available: (body: never) => body['balances']['availableCents'],
    },
    { path: '/v1/me/referrer', available: (body: never) => body['balances']['availableCents'] },
    {
      path: '/v1/me/weddings',
      available: (body: never) => body['summary']['commissionAvailableCents'],
    },
    {
      path: '/v1/me/deletion-preview',
      available: (body: never) => body['payout']['balanceCents'],
    },
  ])(
    'RN02 - o repasse pedido no meio da leitura não separa a comissão do ajuste: $path',
    async ({ path, available }) => {
      const juliana = await planner();
      const { ana, weddingId, referrerId } = await referred(juliana);
      const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
      const commission = await db.commission.update({
        where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
        data: { status: 'available', availableAt: new Date(Date.now() - 60_000) },
      });
      await db.commissionAdjustment.create({
        data: { id: uuidV7(), referrerId, amountCents: -1_000, reason: 'manual', note: 'Teste' },
      });
      const payout = await payoutsOf(referrerId);
      const read = async () =>
        (await http().get(path).set('Cookie', juliana.cookie).expect(200)).body as never;

      const before = await read();
      expect(available(before)).toBe(commission.amountCents - 1_000);
      const during = await writeBetweenReads({
        before: /commission_adjustments/,
        // Como o pedido de repasse: a comissão e o ajuste entram nele juntos.
        write: async () => {
          const { id: payoutId } = await payout('requested');
          await db.$transaction([
            db.commission.update({
              where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
              data: { payoutId },
            }),
            db.commissionAdjustment.updateMany({ where: { referrerId }, data: { payoutId } }),
          ]);
        },
        read,
      });
      expect(during).toEqual(before);
      expect(await read()).not.toEqual(before);
    },
  );

  it('RN08 - a confirmação no meio da leitura do Link de indicação: o status e a comissão são do mesmo instante', async () => {
    const juliana = await planner();
    const { ana, weddingId } = await referred(juliana);
    const created = expectStatus(
      await payForPublication({ app, cookie: ana.cookie, weddingId, endDate }),
      201,
    );
    const paymentId = created.body.paymentId as string;
    const read = async () =>
      (await http().get('/v1/me/referrer/weddings').set('Cookie', juliana.cookie).expect(200))
        .body as unknown;

    const before = await read();
    const during = await writeBetweenReads({
      before: /referred_weddings\(\)/,
      write: async () =>
        expectStatus(await devPaymentEvent({ app, paymentId, event: 'confirm' }), 200),
      read,
    });
    expect(during).toEqual(before);
    expect(await read()).not.toEqual(before);
  });

  it('RN02, RN07 e RN08 (decisão 346) - por casamento, a origem, os pagamentos, o já recebido e o total; nos saldos, o ajuste do Disponível e os repasses pagos', async () => {
    const juliana = await planner();
    const { ana, weddingId, referrerId } = await referred(juliana);
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const payout = await payoutsOf(referrerId);
    const paidPayout = await payout('paid');
    await payout('paid');
    const openPayout = await payout('requested');
    // A comissão da publicação foi paga num repasse.
    const paid = await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
      data: { status: 'paid', paidAt: new Date(), payoutId: paidPayout.id },
    });
    await db.commissionAdjustment.createMany({
      data: [
        { id: uuidV7(), referrerId, amountCents: -5_002, reason: 'manual', note: 'Teste' },
        {
          id: uuidV7(),
          referrerId,
          amountCents: -700,
          reason: 'manual',
          note: 'Teste',
          payoutId: openPayout.id,
        },
      ],
    });

    const byWedding = await http()
      .get('/v1/me/referrer/commissions')
      .query({ view: 'wedding' })
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(byWedding.body.balances).toMatchObject({
      receivedCents: paid.amountCents,
      adjustmentsCents: -5_002,
      paidPayouts: 2,
    });
    expect(byWedding.body.items).toEqual([
      expect.objectContaining({
        weddingId,
        referralSource: 'referral_link',
        paymentsCount: 1,
        availableCents: 0,
        pendingCents: 0,
        receivedCents: paid.amountCents,
        totalCents: paid.amountCents,
        releaseDates: [],
        late: false,
      }),
    ]);
    // Sem percentual novo (315(1)): só o ratePercent que já existia na aba Por pagamento.
    expect(JSON.stringify(byWedding.body)).not.toMatch(/percent/i);

    // A origem acompanha o casamento: reatribuído pelo Admin, vem admin_reassigned.
    await db.wedding.update({
      where: { id: weddingId },
      data: { referralSource: 'admin_reassigned' },
    });
    const reassigned = await http()
      .get('/v1/me/referrer/commissions')
      .query({ view: 'wedding' })
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(reassigned.body.items[0].referralSource).toBe('admin_reassigned');
  });

  it('RN07 (decisão 347(2)) - a linha do ajuste mostra o casamento; nulo no manual e, depois do expurgo, a lápide', async () => {
    const juliana = await planner();
    const { ana, weddingId, referrerId } = await referred(juliana);
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const commission = await db.commission.findUniqueOrThrow({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
    });
    const refund = await db.commissionAdjustment.create({
      data: {
        id: uuidV7(),
        referrerId,
        commissionId: commission.id,
        amountCents: -commission.amountCents,
        reason: 'refund',
      },
    });
    const manual = await db.commissionAdjustment.create({
      data: { id: uuidV7(), referrerId, amountCents: -1_000, reason: 'manual', note: 'Teste' },
    });
    const adjustmentsOf = async () => {
      const list = await http()
        .get('/v1/me/referrer/commissions')
        .set('Cookie', juliana.cookie)
        .expect(200);
      return new Map(
        (
          list.body.items as {
            kind: string;
            adjustmentId?: string;
            coupleNames: string | null;
            weddingPurged: boolean;
          }[]
        )
          .filter((item) => item.kind === 'adjustment')
          .map((item) => [
            item.adjustmentId,
            { coupleNames: item.coupleNames, weddingPurged: item.weddingPurged },
          ]),
      );
    };
    expect(await adjustmentsOf()).toEqual(
      new Map([
        [manual.id, { coupleNames: null, weddingPurged: false }],
        [refund.id, { coupleNames: 'Ana & Marcos', weddingPurged: false }],
      ]),
    );

    await db.wedding.update({
      where: { id: weddingId },
      data: {
        status: 'purged',
        purgedAt: new Date(),
        endDate: null,
        paidThrough: null,
        publicationSource: null,
      },
    });
    expect((await adjustmentsOf()).get(refund.id)).toEqual({
      coupleNames: null,
      weddingPurged: true,
    });
  });

  it('RN02 e RN07 (decisão 350(12)) - por casamento, o Disponível, o Já recebido e o Total levam os ajustes do casal, como o topo; o manual fica só no topo', async () => {
    const juliana = await planner();
    const { ana, weddingId, referrerId } = await referred(juliana);
    const { paymentId } = await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const payout = await payoutsOf(referrerId);
    const paidPayout = await payout('paid');
    const openPayout = await payout('requested');
    const paid = await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
      data: { status: 'paid', paidAt: new Date(), payoutId: paidPayout.id },
    });
    const refund = { referrerId, commissionId: paid.id, reason: 'refund' as const };
    await db.commissionAdjustment.createMany({
      data: [
        // Sem repasse: no Disponível.
        { ...refund, id: uuidV7(), amountCents: -1_000 },
        // Num repasse aberto: o "em repasse" do topo, fora do Disponível e do Já recebido.
        { ...refund, id: uuidV7(), amountCents: -300, payoutId: openPayout.id },
        // Num repasse pago: no Já recebido.
        { ...refund, id: uuidV7(), amountCents: -2_000, payoutId: paidPayout.id },
        // O manual, sem casamento: só no topo.
        { id: uuidV7(), referrerId, amountCents: -7_000, reason: 'manual', note: 'Teste' },
      ],
    });

    const byWedding = await http()
      .get('/v1/me/referrer/commissions')
      .query({ view: 'wedding' })
      .set('Cookie', juliana.cookie)
      .expect(200);
    expect(byWedding.body.balances).toMatchObject({
      availableCents: -1_000 - 7_000,
      receivedCents: paid.amountCents - 2_000,
      inPayoutCents: -300,
    });
    expect(byWedding.body.items).toEqual([
      expect.objectContaining({
        weddingId,
        paymentsCount: 1,
        availableCents: -1_000,
        pendingCents: 0,
        receivedCents: paid.amountCents - 2_000,
        totalCents: paid.amountCents - 1_000 - 300 - 2_000,
      }),
    ]);
  });
});
