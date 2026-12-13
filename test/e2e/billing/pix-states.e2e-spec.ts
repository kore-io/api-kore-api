import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import {
  devPaymentEvent,
  expectStatus,
  payForExtension,
  payForPublication,
  publishByPayment,
} from '../support/factories/payments';
import { seedWedding } from '../support/factories/weddings';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import { signedInUser } from '../support/harness/sessions';

const SUBJECT = 'O banco devolveu o Pix';

/** O que a tela do Pix lê do GET billing (decisão 516), com o gateway local e a rota dev. */
describe('Estados do Pix no GET billing (Publicar e pagar RN10 e RN13; decisão 516)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 4 });
  const endDate = addMonths({ day: eventDate, months: 3 });

  beforeAll(async () => {
    app = await createTestApp();
    // O e-mail sai pela fila: o worker entrega no Mailpit.
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
  });
  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  async function scenario() {
    const [ana, marcos, juliana] = await Promise.all([
      signedInUser({ app }),
      signedInUser({ app }),
      signedInUser({ app }),
    ]);
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    await db.membership.create({ data: { weddingId, userId: marcos.userId, role: 'owner' } });
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: new Date(`${eventDate}T00:00:00Z`) },
    });
    return { ana, marcos, juliana, weddingId };
  }

  const pix = async (cookie: string, weddingId: string) =>
    expectStatus(await payForPublication({ app, cookie, weddingId, endDate, method: 'pix' }), 201)
      .body.paymentId as string;
  const emit = async (paymentId: string, event: string, body: object = {}) =>
    expectStatus(
      await request(app.getHttpServer()).post(`/v1/dev/payments/${paymentId}/${event}`).send(body),
      200,
    );
  const billing = async (cookie: string, weddingId: string) =>
    (
      await request(app.getHttpServer())
        .get(`/v1/weddings/${weddingId}/billing`)
        .set('Cookie', cookie)
        .expect(200)
    ).body as Record<string, unknown>;

  it('516(2) - em análise: só o dono vê; volta a esperar se a análise sai, e publica quando o dinheiro chega', async () => {
    const { ana, juliana, weddingId } = await scenario();
    const paymentId = await pix(ana.cookie, weddingId);
    expect(await billing(ana.cookie, weddingId)).toMatchObject({
      pendingPayment: { paymentId, underReview: false },
      returnedPix: null,
    });

    await emit(paymentId, 'pix-under-review');
    const since = (await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).underReviewAt;
    expect(since).not.toBeNull();
    expect(await billing(ana.cookie, weddingId)).toMatchObject({
      status: 'draft',
      pendingPayment: { paymentId, underReview: true },
    });
    const collaborator = await billing(juliana.cookie, weddingId);
    expect(collaborator).not.toHaveProperty('pendingPayment');
    expect(collaborator).not.toHaveProperty('returnedPix');

    // O mesmo aviso de novo não muda a hora.
    await emit(paymentId, 'pix-under-review');
    expect(
      (await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).underReviewAt,
    ).toEqual(since);
    await emit(paymentId, 'pix-expired');
    expect(await billing(ana.cookie, weddingId)).toMatchObject({
      pendingPayment: { underReview: false },
    });

    await emit(paymentId, 'pix-under-review');
    await emit(paymentId, 'confirm');
    expect(await billing(ana.cookie, weddingId)).toMatchObject({
      status: 'published',
      pendingPayment: null,
      returnedPix: null,
    });
  });

  it('516(2) - sem código: o pixCopyPaste vem nulo e o código aparece sozinho', async () => {
    const { ana, weddingId } = await scenario();
    const paymentId = await pix(ana.cookie, weddingId);
    const { pendingPayment } = await billing(ana.cookie, weddingId);
    await emit(paymentId, 'pix-code-missing');
    expect(await billing(ana.cookie, weddingId)).toMatchObject({
      pendingPayment: { paymentId, method: 'pix', pixCopyPaste: null, underReview: false },
    });
    await emit(paymentId, 'pix-code-arrived');
    expect((await billing(ana.cookie, weddingId)).pendingPayment).toEqual(pendingPayment);
  });

  it('516(1) a (3) - devolvido: o casal vê, cada dono recebe um e-mail só, e some com outro pagamento', async () => {
    const { ana, marcos, juliana, weddingId } = await scenario();
    const paymentId = await pix(ana.cookie, weddingId);
    await emit(paymentId, 'pix-under-review');
    await emit(paymentId, 'pix-returned', { repeat: 2 });
    await emit(paymentId, 'pix-returned');

    const { amountCents, pixReturnedAt } = await db.payment.findUniqueOrThrow({
      where: { id: paymentId },
    });
    expect(await billing(marcos.cookie, weddingId)).toMatchObject({
      status: 'draft',
      awaitingPayment: false,
      pendingPayment: null,
      payments: [],
      returnedPix: {
        paymentId,
        kind: 'publication',
        endDate,
        amountCents,
        returnedAt: pixReturnedAt!.toISOString(),
      },
    });
    expect(await billing(juliana.cookie, weddingId)).not.toHaveProperty('returnedPix');

    for (const { email } of [ana, marcos]) {
      const [message] = await waitForInbox({ to: email, subject: SUBJECT });
      expect(await messageText({ id: message.ID })).toContain(
        'O banco devolveu o Pix da publicação do site.',
      );
      expect(await inbox({ to: email, subject: 'O código Pix venceu' })).toEqual([]);
    }

    const next = await pix(ana.cookie, weddingId);
    expect(await billing(ana.cookie, weddingId)).toMatchObject({
      pendingPayment: { paymentId: next },
      returnedPix: null,
    });
    // O novo que vence não traz o devolvido antigo de volta.
    await db.payment.update({
      where: { id: next },
      data: { status: 'canceled', canceledAt: new Date() },
    });
    expect(await billing(ana.cookie, weddingId)).toMatchObject({ returnedPix: null });
    for (const { email } of [ana, marcos])
      expect(await inbox({ to: email, subject: SUBJECT })).toHaveLength(1);
  });

  it('RN08 - o devolvido que depois aparece pago segue o estorno e o alerta, e sai da tela', async () => {
    const { ana, weddingId } = await scenario();
    const paymentId = await pix(ana.cookie, weddingId);
    await emit(paymentId, 'pix-returned');
    // Outra cobrança da mesma referência, recebida.
    await emit(paymentId, 'confirm');

    const payment = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(['refund_requested', 'refunded']).toContain(payment.status);
    expect(payment.paidAt).not.toBeNull();
    expect(payment.appliedAt).toBeNull();
    expect(await db.alert.count({ where: { type: 'orphan_payment', entityId: paymentId } })).toBe(
      1,
    );
    expect(await billing(ana.cookie, weddingId)).toMatchObject({
      status: 'draft',
      pendingPayment: null,
      returnedPix: null,
    });
  });

  it('516(2) - o site publicado de outro jeito não mostra o devolvido da publicação', async () => {
    const { ana, weddingId } = await scenario();
    await emit(await pix(ana.cookie, weddingId), 'pix-returned');
    expect((await billing(ana.cookie, weddingId)).returnedPix).not.toBeNull();
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        status: 'published',
        publishedAt: new Date(),
        publicationSource: 'courtesy',
        endDate: new Date(`${endDate}T00:00:00Z`),
        paidThrough: new Date(`${endDate}T00:00:00Z`),
      },
    });
    expect(await billing(ana.cookie, weddingId)).toMatchObject({ returnedPix: null });
  });

  it('516(1) a (3) - devolvido na extensão: a data pedida volta na resposta e o e-mail é o da extensão', async () => {
    const { ana, weddingId } = await scenario();
    await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    const to = addMonths({ day: endDate, months: 2 });
    const paymentId = expectStatus(
      await payForExtension({ app, cookie: ana.cookie, weddingId, endDate: to, method: 'pix' }),
      201,
    ).body.paymentId as string;
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'pix-returned' }), 200);
    expect(await billing(ana.cookie, weddingId)).toMatchObject({
      status: 'published',
      endDate,
      returnedPix: { paymentId, kind: 'extension', endDate: to },
    });
    const [message] = await waitForInbox({ to: ana.email, subject: SUBJECT });
    expect(await messageText({ id: message.ID })).toContain(
      'O banco devolveu o Pix da nova data de saída do ar.',
    );
  });
});
