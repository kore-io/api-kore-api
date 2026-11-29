import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DispatchPixKeyNotices } from '@/modules/gifts/application/pix-key/dispatch-pix-key-notices.use-case';
import { PixKeyNoticeDeliveryHandler } from '@/modules/gifts/infrastructure/jobs/pix-key-notices.job';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { SmtpEmailSender } from '@/shared/email/infrastructure/smtp-email-sender';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, waitForInbox } from '../support/harness/mailpit';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const MINUTE = 60_000;
const SUBJECT = 'Pedido de cadastro da chave Pix';

/**
 * A caixa de saída dos avisos da chave Pix do casal (decisão 389; Chave Pix do
 * casal RN10 e RN14): gravados na transação da escrita, enviados pelo worker até
 * o envio ser aceito, com o alerta do Admin aos 15 minutos.
 */
describe('Chave Pix do casal: a caixa de saída dos avisos (banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  async function couple() {
    const ana = await signedInUser({ app });
    const marcos = await signedInUser({ app, name: 'Marcos Rocha' });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.membership.create({ data: { weddingId, userId: marcos.userId, role: 'owner' } });
    return { weddingId, ana, marcos };
  }
  type Couple = Awaited<ReturnType<typeof couple>>;

  const key = () => ({
    keyType: 'email',
    key: `ana.${randomUUID().slice(0, 8)}@gmail.com`,
    holderName: 'Ana Beatriz Moreira',
    city: 'Campinas',
  });
  const ask = (c: Couple, cookie: string, body: object = key()) =>
    request(app.getHttpServer())
      .post(`/v1/weddings/${c.weddingId}/pix-key`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send(body);

  const notices = (weddingId: string) =>
    db.pixKeyNotice.findMany({
      where: { weddingId },
      orderBy: [{ kind: 'asc' }, { id: 'asc' }],
    });
  const alerts = (weddingId: string) =>
    db.alert.findMany({ where: { weddingId, type: 'pix_key_notice_stuck' } });

  async function until(check: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('A condição não chegou.');
  }
  const allSent = (weddingId: string) =>
    until(async () => (await notices(weddingId)).every((notice) => notice.sentAt !== null));

  /** O servidor de e-mail fora do ar para os endereços do casal. */
  function emailDownFor(addresses: string[]) {
    const send = SmtpEmailSender.prototype.send;
    return jest.spyOn(SmtpEmailSender.prototype, 'send').mockImplementation(async function (
      this: SmtpEmailSender,
      input,
    ) {
      if (addresses.includes(input.message.to)) throw new Error('smtp fora');
      return send.call(this, input);
    });
  }

  it('decisão 389 - um aviso por pessoa, com a mensagem cifrada, e apagada quando o envio é aceito', async () => {
    const c = await couple();
    emailDownFor([c.ana.email, c.marcos.email]);
    const data = key();

    await ask(c, c.ana.cookie, data).expect(201);

    const waiting = await notices(c.weddingId);
    expect(waiting.map((notice) => [notice.kind, notice.recipientUserId, notice.sentAt])).toEqual([
      ['first_confirm', c.ana.userId, null],
      ['first_requested', c.marcos.userId, null],
    ]);
    for (const notice of waiting) {
      const stored = notice.messageEncrypted!;
      // Trechos com espaço ou arroba, ou longos: o texto cifrado é aleatório, e três
      // letras apareceriam nele ao acaso.
      for (const secret of [data.key, c.ana.email, c.marcos.email, data.holderName])
        expect(stored).not.toContain(secret);
    }

    jest.restoreAllMocks();
    // A rodada seguinte, passados os 5 minutos sem notícia do envio.
    await worker
      .get(DispatchPixKeyNotices)
      .execute({ now: new Date(Date.now() + 6 * MINUTE), weddingId: c.weddingId });
    await allSent(c.weddingId);

    expect((await notices(c.weddingId)).map((notice) => notice.messageEncrypted)).toEqual([
      null,
      null,
    ]);
    await waitForInbox({ to: c.marcos.email, subject: SUBJECT });
  });

  it('decisão 389 - o pedido recusado não deixa aviso nenhum', async () => {
    const c = await couple();
    await ask(c, c.ana.cookie).expect(201);
    await allSent(c.weddingId);

    await ask(c, c.marcos.cookie).expect(409);

    expect(await notices(c.weddingId)).toHaveLength(2);
    expect(await inbox({ to: c.marcos.email })).toHaveLength(1);
  });

  it('decisão 389 - 15 minutos sem sair: um alerta só do casamento, sem o destinatário nem o texto, e o envio continua', async () => {
    const c = await couple();
    emailDownFor([c.ana.email, c.marcos.email]);
    await ask(c, c.ana.cookie).expect(201);
    const dispatch = worker.get(DispatchPixKeyNotices);
    const at = (minutes: number) => ({
      now: new Date(Date.now() + minutes * MINUTE),
      weddingId: c.weddingId,
    });

    expect(await dispatch.execute(at(14))).toMatchObject({ alerted: 0 });
    expect(await alerts(c.weddingId)).toEqual([]);
    expect(await dispatch.execute(at(16))).toMatchObject({ alerted: 1 });

    const [alert] = await alerts(c.weddingId);
    expect(alert).toMatchObject({
      status: 'open',
      entityType: 'wedding',
      entityId: c.weddingId,
      data: { pending: 2, since: expect.any(String) },
    });
    expect(JSON.stringify(alert)).not.toContain(c.marcos.email);
    // Os mesmos avisos não abrem outro alerta, nem depois de resolvido.
    await db.alert.update({
      where: { id: alert.id },
      data: { status: 'resolved', resolvedAt: new Date() },
    });
    expect(await dispatch.execute(at(30))).toMatchObject({ alerted: 0 });

    jest.restoreAllMocks();
    expect(await dispatch.execute(at(40))).toMatchObject({ queued: 2 });
    await allSent(c.weddingId);
    await waitForInbox({ to: c.ana.email, subject: 'Confirme a chave Pix dos presentes' });
  });

  it('decisão 389 - a fila que desiste devolve o aviso para a próxima rodada; o entregue há pouco não repete', async () => {
    const c = await couple();
    emailDownFor([c.ana.email, c.marcos.email]);
    await ask(c, c.ana.cookie).expect(201);
    await until(async () =>
      (await notices(c.weddingId)).every((notice) => notice.queuedAt !== null),
    );
    const [first] = await notices(c.weddingId);
    const dispatch = worker.get(DispatchPixKeyNotices);
    const now = () => ({ now: new Date(), weddingId: c.weddingId });

    expect(await dispatch.execute(now())).toMatchObject({ queued: 0 });
    await worker
      .get(PixKeyNoticeDeliveryHandler)
      .onGaveUp({ tag: { kind: 'pix_key_notice', data: { noticeId: first.id } } });
    expect(await dispatch.execute(now())).toMatchObject({ queued: 1 });

    const [again] = await notices(c.weddingId);
    expect(again).toMatchObject({ attempts: 2, sentAt: null });
  });
});
