import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ReleaseCommissions } from '@/modules/billing/application/payouts/release-commissions.use-case';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { LocalGatewayStore } from '@/modules/billing/infrastructure/backoffice/local-gateway/local-gateway.store';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { waitForInbox } from '../support/harness/mailpit';
import { publishByPayment } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';
import { writeBetweenReads } from '../support/harness/write-between-reads';
import { seedWedding } from '../support/factories/weddings';
import { markAccountDeleted } from '../support/factories/deleted-accounts';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error('A condição não chegou a tempo.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** A fila de Repasses do Admin (Backoffice - cobrança RN01 e RN09; Repasse RN05). */
describe('Backoffice: fila de Repasses (Backoffice - cobrança RN09; banco real)', () => {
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
  const post = (
    cookie: string,
    path: string,
    body: Record<string, unknown> = {},
    idempotencyKey: string = randomUUID(),
  ) =>
    http()
      .post(`/v1/admin/payouts${path}`)
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', idempotencyKey)
      .send(body);
  const list = (cookie: string, tab: string, referrerId?: string) =>
    http()
      .get('/v1/admin/payouts')
      .query({ status: tab, ...(referrerId ? { referrerId } : {}) })
      .set('Cookie', cookie);

  /** Fabiana com os dados para receber e uma comissão disponível por casamento indicado. */
  async function fabiana({ weddings = 1 }: { weddings?: number } = {}) {
    const seeded = await seedReferrer({ db, kind: 'planner', name: 'Fabiana Soares' });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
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
          plaintext: 'fabiana@soares.com.br',
          context: { table: 'referrer_pix_keys', column: 'key_encrypted' },
        }),
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'fab***@soares.com.br',
        status: 'active',
        confirmedAt: new Date(),
        activeFrom: new Date(),
      },
    });
    const commissions = [];
    for (let index = 0; index < weddings; index++) {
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
      commissions.push(
        await db.commission.findUniqueOrThrow({
          where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
        }),
      );
    }
    await worker.get(ReleaseCommissions).execute({
      now: new Date(Math.max(...commissions.map((c) => c.availableAt.getTime())) + 60_000),
      referrerId: referrer.id,
    });
    const cookie = await openSession({ app, userId: seeded.userId });
    const total = commissions.reduce((sum, c) => sum + c.amountCents, 0);
    const asked = await http()
      .post('/v1/me/referrer/payouts')
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ expectedAmountCents: total })
      .expect(201);
    return {
      ...seeded,
      referrerId: referrer.id,
      cookie,
      commissions,
      payoutId: asked.body.id as string,
      total,
    };
  }

  it('RN09 e RN01 - Solicitados com o indicador e a chave mascarada; o suporte não vê a fila', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support' });
    const { payoutId, referrerId, total } = await fabiana();
    // O nome da fila é o da pessoa, e não o Nome para a assinatura (decisão 436).
    await db.referrer.update({
      where: { id: referrerId },
      data: { planner: { update: { creditName: 'Soares Assessoria' } } },
    });
    const response = await list(admin.cookie, 'requested', referrerId).expect(200);
    expect(
      (response.body.items as { id: string }[]).find((row) => row.id === payoutId),
    ).toMatchObject({
      status: 'requested',
      referrer: {
        id: referrerId,
        kind: 'planner',
        name: 'Fabiana Soares',
        accountDeleted: false,
      },
      amountCents: total,
      pixKeyMasked: 'fab***@soares.com.br',
      holdReason: null,
      releaseAmountCents: null,
      pixKeyType: 'email',
      receiptUrl: null,
      releaseBlock: null,
      canRetry: false,
    });
    expect((await list(support.cookie, 'requested').expect(403)).body.error).toBe(
      'ACTION_NOT_ALLOWED',
    );
  });

  it('RN09 e RN01 (B10-1) - Pagar pede sessão recente; com ela, o Pix sai pelo job e o repasse fica em processamento', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { payoutId, referrerId } = await fabiana();
    await db.session.updateMany({
      where: { userId: admin.userId },
      data: { authenticatedAt: new Date(Date.now() - 60 * 60_000) },
    });
    expect((await post(admin.cookie, `/${payoutId}/pay`).expect(403)).body.error).toBe(
      'REAUTH_REQUIRED',
    );
    await db.session.updateMany({
      where: { userId: admin.userId },
      data: { authenticatedAt: new Date() },
    });

    // Sem o Idempotency-Key, 400 (decisão 259(3)).
    expect(
      (
        await http()
          .post(`/v1/admin/payouts/${payoutId}/pay`)
          .set('Cookie', admin.cookie)
          .set('Origin', ORIGIN)
          .expect(400)
      ).body.error,
    ).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const key = randomUUID();
    expect((await post(admin.cookie, `/${payoutId}/pay`, {}, key).expect(200)).body).toEqual({
      status: 'processing',
    });
    // A mesma chave (o clique repetido) responde igual, sem outro Pix.
    expect((await post(admin.cookie, `/${payoutId}/pay`, {}, key).expect(200)).body).toEqual({
      status: 'processing',
    });
    const paidLog = await db.applicationLog.findMany({
      where: { action: 'payout.processing', entityId: payoutId },
    });
    expect(paidLog).toEqual([
      expect.objectContaining({
        actorUserId: admin.userId,
        data: expect.objectContaining({ referrerId, amountCents: expect.any(Number) }),
      }),
    ]);
    // O job manda o Pix (o gateway local o deixa em processamento até a confirmação).
    const { externalRef } = await db.payout.findUniqueOrThrow({ where: { id: payoutId } });
    await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );
    expect(await db.payout.findUniqueOrThrow({ where: { id: payoutId } })).toMatchObject({
      status: 'processing',
      paidByUserId: admin.userId,
    });
    const requested = await list(admin.cookie, 'requested', referrerId).expect(200);
    expect(
      (requested.body.items as { id: string; status: string }[]).find((row) => row.id === payoutId),
    ).toMatchObject({ status: 'processing', processingAt: expect.any(String) });
    // A segunda aba (outra chave) não manda outro: só sai de Solicitado.
    expect((await post(admin.cookie, `/${payoutId}/pay`).expect(409)).body.error).toBe(
      'PAYOUT_NOT_REQUESTED',
    );
    // RN09 e decisão 355(1): sem o alerta payout_failed, o Tentar de novo recusa
    // (um repasse que não falhou pode pagar duas vezes), sem consultar nem logar.
    expect((await post(admin.cookie, `/${payoutId}/retry`).expect(409)).body).toEqual({
      statusCode: 409,
      error: 'PAYOUT_NOT_FAILED',
      message: expect.any(String),
    });
    expect(await db.payout.findUniqueOrThrow({ where: { id: payoutId } })).toMatchObject({
      status: 'processing',
    });
    expect(
      await db.applicationLog.count({ where: { action: 'payout.retried', entityId: payoutId } }),
    ).toBe(0);
  });

  it('RN09 e decisão 355(1) - com o alerta payout_failed, o Tentar de novo consulta o gateway; fora do ar, 503 sem mudar nada', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { payoutId, total } = await fabiana();
    expect(
      (await post(admin.cookie, `/${payoutId}/pay`, {}, randomUUID()).expect(200)).body,
    ).toEqual({ status: 'processing' });
    const { externalRef } = await db.payout.findUniqueOrThrow({ where: { id: payoutId } });
    await until(
      () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
      (value) => value !== null,
    );
    const row = async () => {
      const { referrerId } = await db.payout.findUniqueOrThrow({ where: { id: payoutId } });
      const response = await list(admin.cookie, 'requested', referrerId).expect(200);
      return (response.body.items as { id: string; canRetry: boolean }[]).find(
        (item) => item.id === payoutId,
      )!;
    };
    // Decisão 424(3): sem a falha, não há o Tentar de novo.
    expect(await row()).toMatchObject({ status: 'processing', canRetry: false });
    // O alerta que a conciliação abre no Pix sem resposta (B7-2).
    await db.alert.create({
      data: {
        id: uuidV7(),
        type: 'payout_failed',
        entityType: 'payout',
        entityId: payoutId,
        data: { reason: 'transfer_not_found' },
      },
    });
    // Decisão 415(8): o valor e o nome do indicador são lidos na hora, pelo repasse.
    const shown = await http().get('/v1/admin/alerts').set('Cookie', admin.cookie).expect(200);
    expect(
      (shown.body.items as { entityId: string; data: unknown }[]).find(
        (item) => item.entityId === payoutId,
      ),
    ).toMatchObject({
      weddingBlocked: false,
      data: {
        reason: 'transfer_not_found',
        amountCents: total,
        referrerName: 'Fabiana Soares',
        referrerNameAccountDeleted: false,
      },
    });
    expect(
      (await db.alert.findFirstOrThrow({ where: { type: 'payout_failed', entityId: payoutId } }))
        .data,
    ).toEqual({ reason: 'transfer_not_found' });
    expect(await row()).toMatchObject({ canRetry: true });
    const before = await db.payout.findUniqueOrThrow({ where: { id: payoutId } });

    // O gateway fora do ar na consulta: 503, e o repasse fica como estava.
    await app.get(LocalGatewayStore).failNextCalls({ count: 1, scope: externalRef });
    expect((await post(admin.cookie, `/${payoutId}/retry`).expect(503)).body).toEqual({
      statusCode: 503,
      error: 'GATEWAY_UNAVAILABLE',
      message: expect.any(String),
    });
    expect(await db.payout.findUniqueOrThrow({ where: { id: payoutId } })).toEqual(before);
    expect(
      await db.alert.count({
        where: { type: 'payout_failed', entityId: payoutId, status: 'open' },
      }),
    ).toBe(1);
    expect(
      await db.applicationLog.count({ where: { action: 'payout.retried', entityId: payoutId } }),
    ).toBe(0);

    // Com o gateway de volta: consulta, o Pix existe e segue pendente.
    expect((await post(admin.cookie, `/${payoutId}/retry`).expect(200)).body).toEqual({
      status: 'pending',
    });
    // O Tentar de novo fica no log com quem pediu e o que a consulta achou (RN01).
    expect(
      await db.applicationLog.findFirstOrThrow({
        where: { action: 'payout.retried', entityId: payoutId },
      }),
    ).toMatchObject({
      actorUserId: admin.userId,
      data: expect.objectContaining({ gatewayStatus: 'processing', result: 'pending' }),
    });
  });

  it('RN09 (decisões 355(1) e 424(3)) - com o payout_failed já resolvido, não há o Tentar de novo: canRetry falso na fila e 409 PAYOUT_NOT_FAILED na rota', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { payoutId, referrerId } = await fabiana();
    expect(
      (await post(admin.cookie, `/${payoutId}/pay`, {}, randomUUID()).expect(200)).body,
    ).toEqual({ status: 'processing' });
    await db.alert.create({
      data: {
        id: uuidV7(),
        type: 'payout_failed',
        entityType: 'payout',
        entityId: payoutId,
        status: 'resolved',
        resolvedByUserId: admin.userId,
        resolvedAt: new Date(),
        data: { reason: 'transfer_not_found' },
      },
    });

    const response = await list(admin.cookie, 'requested', referrerId).expect(200);
    expect(response.body.items).toEqual([
      expect.objectContaining({ id: payoutId, status: 'processing', canRetry: false }),
    ]);
    expect((await post(admin.cookie, `/${payoutId}/retry`).expect(409)).body.error).toBe(
      'PAYOUT_NOT_FAILED',
    );
    expect(
      await db.applicationLog.count({ where: { action: 'payout.retried', entityId: payoutId } }),
    ).toBe(0);
  });

  it('RN09 e Repasse RN05 - as conferências do Pagar pela rota: valor diferente da soma, repasse retido e troca da chave em curso, sem Pix', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const pay = async (payoutId: string) =>
      (await post(admin.cookie, `/${payoutId}/pay`, {}, randomUUID()).expect(409)).body as Record<
        string,
        unknown
      >;

    // O Admin liberou sem recalcular: a soma não bate com o pedido.
    const mismatch = await fabiana();
    await db.commission.update({
      where: { id: mismatch.commissions[0].id },
      data: { status: 'reversed', reversedAt: new Date() },
    });
    await db.payout.update({
      where: { id: mismatch.payoutId },
      data: { status: 'requested', holdReason: null },
    });
    expect(await pay(mismatch.payoutId)).toMatchObject({ error: 'PAYOUT_AMOUNT_MISMATCH' });

    const held = await fabiana();
    await db.payout.update({
      where: { id: held.payoutId },
      data: { status: 'held', holdReason: 'refund' },
    });
    expect(await pay(held.payoutId)).toMatchObject({ error: 'PAYOUT_HELD', status: 'held' });

    const changing = await fabiana();
    await db.referrerPixKey.create({
      data: {
        id: uuidV7(),
        referrerId: changing.referrerId,
        keyType: 'email',
        keyEncrypted: 'cifrado',
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'nov***@soares.com.br',
        status: 'pending_activation',
        confirmedAt: new Date(),
        activeFrom: new Date(Date.now() + 48 * 60 * 60_000),
      },
    });
    expect(await pay(changing.payoutId)).toMatchObject({ error: 'PIX_KEY_CHANGE_PENDING' });

    for (const { payoutId } of [mismatch, held, changing])
      expect((await db.payout.findUniqueOrThrow({ where: { id: payoutId } })).status).not.toBe(
        'processing',
      );
  });

  it('RN09 - Recusar com motivo: as comissões voltam ao saldo, o pedido não conta para os 30 dias e sai o e-mail', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const person = await fabiana();
    await post(admin.cookie, `/${person.payoutId}/reject`, {
      reason: 'Chave Pix não confere.',
    }).expect(200);
    expect(await db.payout.findUniqueOrThrow({ where: { id: person.payoutId } })).toMatchObject({
      status: 'rejected',
      rejectReason: 'Chave Pix não confere.',
      rejectedAt: expect.any(Date),
    });
    expect(await db.commission.count({ where: { payoutId: person.payoutId } })).toBe(0);
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'payout.rejected', entityId: person.payoutId, actorUserId: admin.userId },
    });
    const user = await db.user.findUniqueOrThrow({ where: { id: person.userId } });
    const [email] = await waitForInbox({ to: user.email! });
    expect(email.Subject).toBe('Repasse recusado');
    expect(
      (
        await post(admin.cookie, `/${person.payoutId}/reject`, {
          reason: 'De novo, por engano.',
        }).expect(409)
      ).body.error,
    ).toBe('PAYOUT_NOT_REQUESTED');
    // O recusado não conta para os 30 dias: ela pede de novo agora.
    await http()
      .post('/v1/me/referrer/payouts')
      .set('Cookie', person.cookie)
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ expectedAmountCents: person.total })
      .expect(201);
  });

  it('RN09 - o repasse recusado no meio da fila: o total e as linhas são do mesmo instante', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const person = await fabiana();
    const read = async () =>
      (await list(admin.cookie, 'requested', person.referrerId).expect(200)).body as {
        total: number;
      };

    const before = await read();
    expect(before.total).toBe(1);
    const during = await writeBetweenReads({
      before: /"payouts"."requested_at"/,
      write: () =>
        post(admin.cookie, `/${person.payoutId}/reject`, {
          reason: 'Chave Pix não confere.',
        }).expect(200),
      read,
    });
    expect(during).toEqual(before);
    expect(await read()).toMatchObject({ total: 0, items: [] });
  });

  it('RN09 - Retido pela comissão estornada: o Liberar recalcula sem ela; abaixo do mínimo, 409 PAYOUT_BELOW_MINIMUM', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const two = await fabiana({ weddings: 2 });
    const [reversed, kept] = two.commissions;
    // O estorno da comissão retém o repasse (o trigger do 9b).
    await db.commission.update({
      where: { id: reversed.id },
      data: { status: 'reversed', reversedAt: new Date() },
    });
    const held = await list(admin.cookie, 'held', two.referrerId).expect(200);
    expect(
      (held.body.items as { id: string }[]).find((row) => row.id === two.payoutId),
    ).toMatchObject({
      status: 'held',
      holdReason: 'refund',
      heldCommissions: [
        expect.objectContaining({ coupleNames: 'Ana & Marcos', status: 'reversed' }),
      ],
      releaseAmountCents: kept.amountCents,
      releaseBlock: null,
    });
    expect((await post(admin.cookie, `/${two.payoutId}/release`).expect(200)).body).toEqual({
      status: 'requested',
      amountCents: kept.amountCents,
    });
    expect(await db.payout.findUniqueOrThrow({ where: { id: two.payoutId } })).toMatchObject({
      status: 'requested',
      holdReason: null,
      amountCents: kept.amountCents,
    });
    expect(
      (await db.commission.findUniqueOrThrow({ where: { id: reversed.id } })).payoutId,
    ).toBeNull();
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'payout.released', entityId: two.payoutId },
    });

    const one = await fabiana();
    await db.commission.update({
      where: { id: one.commissions[0].id },
      data: { status: 'reversed', reversedAt: new Date() },
    });
    // Decisão 424(4): a fila diz o motivo antes, com o mínimo da recusa.
    const { payoutMinCents } = await db.referralSettings.findFirstOrThrow();
    const blocked = await list(admin.cookie, 'held', one.referrerId).expect(200);
    expect(blocked.body.items[0]).toMatchObject({
      releaseAmountCents: 0,
      releaseBlock: { reason: 'below_minimum', minimumCents: payoutMinCents },
    });
    const below = await post(admin.cookie, `/${one.payoutId}/release`).expect(409);
    expect(below.body).toMatchObject({ error: 'PAYOUT_BELOW_MINIMUM', amountCents: 0 });
  });

  it('RN09 (decisão 424) - o retido diz por que cada comissão está retida e por que o Liberar não vale, na mesma ordem da rota', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const person = await fabiana({ weddings: 2 });
    const [first, second] = person.commissions;
    const hold = (commissionId: string) =>
      db.commission.update({ where: { id: commissionId }, data: { status: 'held' } });
    await db.payment.update({
      where: { id: first.paymentId },
      data: { status: 'refund_requested', refundOrigin: 'couple', refundRequestedAt: new Date() },
    });
    await hold(first.id);
    await db.payment.update({
      where: { id: second.paymentId },
      data: { status: 'disputed', disputedAt: new Date() },
    });
    await hold(second.id);
    const row = async () =>
      (await list(admin.cookie, 'held', person.referrerId).expect(200)).body.items[0] as {
        heldCommissions: { heldBy: string | null }[];
        releaseBlock: { reason: string } | null;
      };
    const refused = async () =>
      (await post(admin.cookie, `/${person.payoutId}/release`).expect(409)).body.error as string;

    const held = await row();
    expect(held.heldCommissions.map((commission) => commission.heldBy).sort()).toEqual([
      'dispute',
      'refund',
    ]);
    expect(held.releaseBlock?.reason).toBe('held');
    expect(await refused()).toBe('PAYOUT_HELD');

    await db.referrerPixKey.create({
      data: {
        id: uuidV7(),
        referrerId: person.referrerId,
        keyType: 'email',
        keyEncrypted: 'cifrado',
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'nov***@soares.com.br',
        status: 'pending_activation',
        confirmedAt: new Date(),
        activeFrom: new Date(Date.now() + 48 * 60 * 60_000),
      },
    });
    expect((await row()).releaseBlock?.reason).toBe('pix_key_change');
    expect(await refused()).toBe('PIX_KEY_CHANGE_PENDING');

    await db.referrer.update({ where: { id: person.referrerId }, data: { status: 'blocked' } });
    expect((await row()).releaseBlock?.reason).toBe('referrer_blocked');
    expect(await refused()).toBe('REFERRER_BLOCKED');
  });

  it('RN09 (decisão 424(1) e (5)) - a aba Repasses do detalhe: o comprovante ainda nulo e só as chaves que já valeram', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const person = await fabiana();
    // A aba decifra o CPF para a máscara; o do cenário é só um preenchimento.
    await db.referrer.update({
      where: { id: person.referrerId },
      data: {
        taxIdEncrypted: await app.get<FieldCipher>(FIELD_CIPHER).encrypt({
          plaintext: '52998224725',
          context: { table: 'referrers', column: 'tax_id_encrypted' },
        }),
      },
    });
    const key = (keyMasked: string, status: 'replaced' | 'canceled' | 'pending_activation') =>
      db.referrerPixKey.create({
        data: {
          id: uuidV7(),
          referrerId: person.referrerId,
          keyType: 'phone',
          keyEncrypted: 'cifrado',
          keyHash: `hash-${randomUUID()}`,
          keyMasked,
          status,
          activeFrom: new Date('2026-01-10T12:00:00Z'),
          ...(status === 'replaced' ? { replacedAt: new Date('2026-02-10T12:00:00Z') } : {}),
          ...(status === 'canceled' ? { canceledAt: new Date() } : {}),
        },
      });
    await key('antiga', 'replaced');
    await key('cancelada', 'canceled');
    await key('esperando', 'pending_activation');

    const { body } = await http()
      .get(`/v1/admin/referrers/${person.referrerId}`)
      .query({ tab: 'payouts' })
      .set('Cookie', admin.cookie)
      .expect(200);
    expect(body.payouts.items[0]).toMatchObject({ id: person.payoutId, receiptUrl: null });
    expect(body.pixKeyHistory).toEqual([
      {
        pixKeyMasked: 'fab***@soares.com.br',
        pixKeyType: 'email',
        activeFrom: expect.any(String),
        replacedAt: null,
      },
      {
        pixKeyMasked: 'antiga',
        pixKeyType: 'phone',
        activeFrom: '2026-01-10T12:00:00.000Z',
        replacedAt: '2026-02-10T12:00:00.000Z',
      },
    ]);
  });
  it('Conta RN11 - o repasse e o alerta de quem teve a conta excluída vêm com a marca', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { payoutId, referrerId } = await fabiana();
    await db.alert.create({
      data: {
        id: uuidV7(),
        type: 'payout_failed',
        entityType: 'payout',
        entityId: payoutId,
        data: { reason: 'transfer_not_found' },
      },
    });
    const { userId } = await db.referrer.findUniqueOrThrow({ where: { id: referrerId } });
    await markAccountDeleted({ db, userId });

    const response = await list(admin.cookie, 'requested', referrerId).expect(200);

    expect(response.body.items[0].referrer).toMatchObject({ accountDeleted: true });
    const shown = await http().get('/v1/admin/alerts').set('Cookie', admin.cookie).expect(200);
    expect(
      (shown.body.items as { entityId: string; data: unknown }[]).find(
        (item) => item.entityId === payoutId,
      )?.data,
    ).toMatchObject({ referrerNameAccountDeleted: true });
  });
});
