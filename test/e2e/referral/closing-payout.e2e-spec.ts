import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { ExecuteAccountDeletions } from '@/modules/billing/application/account-deletion/execute-account-deletions.use-case';
import { CreateClosingPayouts } from '@/modules/billing/application/payouts/create-closing-payouts.use-case';
import {
  PayPayout,
  SendPayoutTransfer,
} from '@/modules/billing/application/payouts/payout-transfers.use-cases';
import { RejectPayout } from '@/modules/billing/application/payouts/payout-admin.use-cases';
import { ReleaseCommissions } from '@/modules/billing/application/payouts/release-commissions.use-case';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { LocalGatewayStore } from '@/modules/billing/infrastructure/backoffice/local-gateway/local-gateway.store';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { TAX_ID_HASHER, type TaxIdHasher } from '@/shared/crypto/application/tax-id-hasher.port';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import {
  devPaymentEvent,
  expectStatus,
  publishByPayment,
  randomCpf,
} from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60_000;
const PIX_KEY_CONTEXT = { table: 'referrer_pix_keys', column: 'key_encrypted' };
/** O e-mail 12 da Voz: o repasse pago a quem já saiu. */
const CLOSING_PAID = 'Pagamos o saldo da sua conta do Kore';
const MORE_TO_COME = 'Pagamos um repasse da sua conta do Kore';
const CLOSING_EMAIL_CONTEXT = { table: 'referrers', column: 'closing_email_encrypted' };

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
 * O repasse de encerramento da conta excluída e o documento de quem saiu (Conta RN15 e RN16;
 * decisões 471(5) e (9), 484(4), 484(10) L1 e L3; banco real, relógio injetado).
 */
describe('Conta: repasse de encerramento (Conta RN15 e RN16; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  /** O dono das tabelas: o backoffice não escreve em `account_deletion_requests`. */
  let owner: Client;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 4 });
  const endDate = addMonths({ day: eventDate, months: 3 });

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
    owner = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await owner.connect();
  });

  afterAll(async () => {
    await owner?.end();
    await worker?.close();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const admin = (cookie: string, method: 'get' | 'post' | 'put', path: string, body?: object) =>
    http()[method](`/v1/admin${path}`).set('Cookie', cookie).set('Origin', ORIGIN).send(body);
  const run = (referrerId: string, now = new Date()) =>
    worker.get(CreateClosingPayouts).execute({ now, referrerId });
  const payoutsOf = (referrerId: string) =>
    db.payout.findMany({ where: { referrerId }, orderBy: { createdAt: 'asc' } });
  const alertsOf = (referrerId: string, type: string) =>
    db.alert.findMany({ where: { type: type as never, entityId: referrerId } });
  const stateOf = async (referrerId: string, now = new Date()) => {
    const [row] = await db.$queryRaw<{ state: string; reason: string | null; balance: number }[]>`
      SELECT state, reason, balance_cents AS balance
      FROM referrer_closing_state(${referrerId}::uuid, ${now}::timestamptz)`;
    return row;
  };

  /**
   * Juliana, que saiu: a conta excluída (sem e-mail nem nome, com o e-mail do encerramento
   * guardado cifrado), o documento e a chave Pix de antes do pedido, e uma comissão por valor.
   */
  async function juliana({
    amounts = [3100],
    release = true,
    key = 'old',
    taxId = randomCpf(),
    keepEmail = true,
    close = true,
  }: {
    amounts?: number[];
    release?: boolean;
    key?: 'old' | 'none' | 'email_change';
    taxId?: string;
    keepEmail?: boolean;
    close?: boolean;
  } = {}) {
    const seeded = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: seeded.userId } });
    const cipher = app.get<FieldCipher>(FIELD_CIPHER);
    const digest = app.get<TaxIdHasher>(TAX_ID_HASHER).digest({ taxId });
    await db.referrer.update({
      where: { id: referrer.id },
      data: {
        taxIdType: 'cpf',
        taxIdEncrypted: await cipher.encrypt({
          plaintext: taxId,
          context: { table: 'referrers', column: 'tax_id_encrypted' },
        }),
        taxIdHash: digest.hash,
        taxIdHashVersion: digest.version,
      },
    });
    const longAgo = new Date(Date.now() - 60 * DAY);
    if (key !== 'none')
      await db.referrerPixKey.create({
        data: {
          id: uuidV7(),
          createdAt: longAgo,
          referrerId: referrer.id,
          keyType: 'email',
          keyEncrypted: await cipher.encrypt({
            plaintext: 'juliana@pradoassessoria.com.br',
            context: PIX_KEY_CONTEXT,
          }),
          keyHash: `hash-${randomUUID()}`,
          keyMasked: 'jul***@pradoassessoria.com.br',
          status: 'active',
          confirmedAt: longAgo,
          activeFrom: longAgo,
          activationCause: key === 'email_change' ? 'email_change' : null,
        },
      });
    const commissions = [];
    for (const amountCents of amounts) {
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
        await db.commission.update({
          where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
          data: { amountCents },
        }),
      );
    }
    if (release && commissions.length > 0)
      await worker.get(ReleaseCommissions).execute({
        now: new Date(Math.max(...commissions.map((c) => c.availableAt.getTime())) + 60_000),
        referrerId: referrer.id,
      });
    if (close) await closeAccount({ referrerId: referrer.id, userId: seeded.userId, keepEmail });
    return {
      ...seeded,
      referrerId: referrer.id,
      email: `${seeded.referralCode}@kore.local`,
      taxId,
      commissions,
    };
  }

  /** O fim dos 7 dias e a lápide da conta: o que a rotina da exclusão deixa. */
  async function closeAccount({
    referrerId,
    userId,
    keepEmail,
  }: {
    referrerId: string;
    userId: string;
    keepEmail: boolean;
  }) {
    const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
    const requestedAt = new Date(Date.now() - 10 * DAY);
    await owner.query(
      `INSERT INTO account_deletion_requests
         (id, user_id, origin, requested_at, access_ends_on, status, access_removed_at, completed_at)
       VALUES ($1, $2, 'self', $3, $4::date, 'completed', $5, $5)`,
      [
        uuidV7(),
        userId,
        requestedAt,
        new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10),
        new Date(Date.now() - 3 * DAY),
      ],
    );
    await db.referrer.update({
      where: { id: referrerId },
      data: {
        status: 'inactive',
        deactivatedAt: new Date(Date.now() - 3 * DAY),
        closingEmailEncrypted: keepEmail
          ? await app.get<FieldCipher>(FIELD_CIPHER).encrypt({
              plaintext: user.email!,
              context: CLOSING_EMAIL_CONTEXT,
            })
          : null,
      },
    });
    await db.user.update({
      where: { id: userId },
      data: { status: 'deleted', deletedAt: new Date(), email: null, name: null },
    });
  }

  /** Para provar que um e-mail não sai: o envio é depois do commit. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));
  const staffAdmin = () => staffUser({ app, role: 'admin' });

  it('RN15 - R$ 31,00 (abaixo do mínimo) viram o repasse de encerramento, sem o mínimo nem os 30 dias; o Admin paga e o e-mail do encerramento é usado e apagado', async () => {
    const person = await juliana({ amounts: [3100] });
    expect(await stateOf(person.referrerId)).toMatchObject({ state: 'ready', balance: 3100 });

    expect(await run(person.referrerId)).toMatchObject({ created: 1 });
    const [payout] = await payoutsOf(person.referrerId);
    expect(payout).toMatchObject({
      status: 'requested',
      isClosing: true,
      amountCents: 3100,
      pixKeyMasked: 'jul***@pradoassessoria.com.br',
    });
    expect(
      await db.commission.findUniqueOrThrow({ where: { id: person.commissions[0].id } }),
    ).toMatchObject({ payoutId: payout.id });
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'payout.closing_created', entityId: payout.id },
    });
    // Rodar de novo não cria outro (o repasse aberto), nem alerta.
    expect(await run(person.referrerId)).toMatchObject({ created: 0 });
    expect(await payoutsOf(person.referrerId)).toHaveLength(1);
    expect(await stateOf(person.referrerId)).toMatchObject({ state: 'created', balance: 3100 });

    // O Admin paga como os outros: o indicador está inativo, e isso não barra o encerramento.
    await worker.get(PayPayout).execute({
      payoutId: payout.id,
      adminUserId: (await staffAdmin()).userId,
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    await until(
      () =>
        app.get(LocalGatewayStore).transferByReference({ externalReference: payout.externalRef }),
      (value) => value !== null,
    );
    expect(
      await app
        .get(LocalGatewayStore)
        .transferByReference({ externalReference: payout.externalRef }),
    ).toMatchObject({ amount_cents: 3100 });
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } }))
        .closingEmailEncrypted,
    ).not.toBeNull();

    expectStatus(
      await devPaymentEvent({ app, paymentId: payout.externalRef, event: 'payout-paid' }),
      200,
    );
    expect(await db.payout.findUniqueOrThrow({ where: { id: payout.id } })).toMatchObject({
      status: 'paid',
    });
    // 499(1): o e-mail 12, sem botão, foi ao endereço guardado; só o pago o apaga (484(4)).
    const [mail] = await waitForInbox({ to: person.email, subject: CLOSING_PAID });
    const text = await messageText({ id: mail.ID });
    expect(text).toContain('Olá!');
    expect(text).not.toContain('http');
    expect(await inbox({ to: person.email, subject: 'Repasse pago' })).toHaveLength(0);
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } }))
        .closingEmailEncrypted,
    ).toBeNull();
    expect(await stateOf(person.referrerId)).toMatchObject({ state: 'paid', balance: 0 });
  });

  it('RN15 - o encerramento espera todas as comissões liberarem; depois paga tudo de uma vez', async () => {
    const person = await juliana({ amounts: [2000, 1500], release: false });
    expect(await run(person.referrerId)).toMatchObject({ created: 0 });
    expect(await payoutsOf(person.referrerId)).toHaveLength(0);
    expect(await stateOf(person.referrerId)).toMatchObject({ state: 'waiting_commissions' });
    // Uma liberou e a outra não: continua esperando.
    await db.commission.update({
      where: { id: person.commissions[0].id },
      data: { status: 'available' },
    });
    expect(await run(person.referrerId)).toMatchObject({ created: 0 });
    expect(await stateOf(person.referrerId)).toMatchObject({ state: 'waiting_commissions' });
    // Retida ou bloqueada também não é fim: espera.
    await db.commission.update({
      where: { id: person.commissions[1].id },
      data: { status: 'blocked', blockReason: 'admin' },
    });
    expect(await run(person.referrerId)).toMatchObject({ created: 0 });
    // Caiu: o estorno é um fim, e sobra o que liberou.
    await db.commission.update({
      where: { id: person.commissions[1].id },
      data: { status: 'reversed', blockReason: null, reversedAt: new Date() },
    });
    expect(await run(person.referrerId)).toMatchObject({ created: 1 });
    expect((await payoutsOf(person.referrerId))[0]).toMatchObject({ amountCents: 2000 });
    // Sem comissão nenhuma depois disso, a rotina nem olha mais o indicador.
    expect(await alertsOf(person.referrerId, 'closing_payout_check')).toHaveLength(0);
  });

  describe('524(4) - com parcelas do cartão a entrar, dois repasses', () => {
    /**
     * Juliana saiu com `amounts` já disponíveis (antes da saída) e uma venda no cartão em 3x,
     * com 3 partes de R$ 10,00 ainda a receber.
     */
    async function leavingWithParts({ amounts = [3100] }: { amounts?: number[] } = {}) {
      const person = await juliana({ amounts, close: false });
      await db.commission.updateMany({
        where: { referrerId: person.referrerId },
        data: { availableAt: new Date(Date.now() - 5 * DAY) },
      });
      const ana = await signedInUser({ app });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      await db.wedding.update({
        where: { id: weddingId },
        data: {
          eventDate: new Date(`${eventDate}T00:00:00Z`),
          referrerId: person.referrerId,
          referralSource: 'referral_link',
        },
      });
      const { paymentId } = await publishByPayment({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate,
        installments: 3,
      });
      await db.commission.updateMany({ where: { paymentId }, data: { amountCents: 1000 } });
      const parts = await db.commission.findMany({
        where: { paymentId },
        orderBy: { installmentNumber: 'asc' },
      });
      expect(parts).toHaveLength(3);
      await closeAccount({
        referrerId: person.referrerId,
        userId: person.userId,
        keepEmail: true,
      });
      return { ...person, parts };
    }
    const receive = (id: string) =>
      db.commission.update({
        where: { id },
        data: { status: 'available', receivedAt: new Date(), availableAt: new Date() },
      });
    const fall = (id: string) =>
      db.commission.update({ where: { id }, data: { status: 'reversed', reversedAt: new Date() } });
    const keptEmail = async (referrerId: string) =>
      (await db.referrer.findUniqueOrThrow({ where: { id: referrerId } })).closingEmailEncrypted;
    const seenByAdmin = async (referrerId: string) => {
      const { cookie } = await staffAdmin();
      const { body } = await admin(cookie, 'get', `/referrers/${referrerId}`).expect(200);
      return (body as { referrer: { closing: Record<string, unknown> } }).referrer.closing;
    };
    async function pay({ id, externalRef }: { id: string; externalRef: string }) {
      await worker.get(PayPayout).execute({
        payoutId: id,
        adminUserId: (await staffAdmin()).userId,
        idempotencyKey: randomUUID(),
        now: new Date(),
      });
      await until(
        () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
        (value) => value !== null,
      );
      expectStatus(
        await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-paid' }),
        200,
      );
    }

    it('o disponível sai já, nada sai no meio, e o resto sai depois da última parcela; o e-mail fica até o último', async () => {
      const person = await leavingWithParts();
      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      const [first] = await payoutsOf(person.referrerId);
      expect(first).toMatchObject({ amountCents: 3100, isClosing: true });
      await pay(first);
      const [mail] = await waitForInbox({ to: person.email, subject: MORE_TO_COME });
      expect(await messageText({ id: mail.ID })).toContain('O que ainda for liberado');
      expect(await keptEmail(person.referrerId)).not.toBeNull();

      for (const part of person.parts.slice(0, 2)) {
        await receive(part.id);
        expect(await run(person.referrerId)).toMatchObject({ created: 0, writtenOff: 0 });
      }
      expect(await stateOf(person.referrerId)).toMatchObject({
        state: 'waiting_installments',
        balance: 2000,
      });
      expect(await keptEmail(person.referrerId)).not.toBeNull();
      expect(await seenByAdmin(person.referrerId)).toMatchObject({
        state: 'waiting_installments',
        firstPayoutPaid: true,
        expectedDate: person.parts[2].availableAt.toISOString(),
      });

      await receive(person.parts[2].id);
      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      const [, last] = await payoutsOf(person.referrerId);
      expect(last).toMatchObject({ amountCents: 3000, isClosing: true });
      await pay(last);
      await waitForInbox({ to: person.email, subject: CLOSING_PAID });
      expect(await keptEmail(person.referrerId)).toBeNull();
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'paid', balance: 0 });
      expect(await run(person.referrerId)).toMatchObject({ created: 0 });
    });

    it('sem nada disponível na saída, um repasse só, depois da última parcela', async () => {
      const person = await leavingWithParts({ amounts: [] });
      for (const part of person.parts.slice(0, 2)) await receive(part.id);
      expect(await run(person.referrerId)).toMatchObject({ created: 0 });
      const waiting = { state: 'waiting_installments', balanceCents: 2000, firstPayoutPaid: false };
      expect(await seenByAdmin(person.referrerId)).toMatchObject({
        ...waiting,
        expectedDate: person.parts[2].availableAt.toISOString(),
      });
      await db.commission.update({
        where: { id: person.parts[2].id },
        data: { availableAt: new Date(Date.now() - 2 * DAY) },
      });
      expect(await seenByAdmin(person.referrerId)).toMatchObject({
        ...waiting,
        expectedDate: null,
      });
      await receive(person.parts[2].id);
      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      expect(await payoutsOf(person.referrerId)).toMatchObject([{ amountCents: 3000 }]);
    });

    it('528 - a parte liberada entre a saída e a criação vai no primeiro repasse, com todo o saldo da hora', async () => {
      const person = await leavingWithParts();
      await receive(person.parts[0].id);
      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      expect(await payoutsOf(person.referrerId)).toMatchObject([{ amountCents: 4100 }]);
      // As últimas partes entram antes de o Admin pagar: o e-mail ainda não é o final (529).
      for (const part of person.parts.slice(1)) await receive(part.id);
      await pay((await payoutsOf(person.referrerId))[0]);
      const [mail] = await waitForInbox({ to: person.email, subject: MORE_TO_COME });
      expect(await messageText({ id: mail.ID })).toContain('O que ainda for liberado');
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'ready', balance: 2000 });
      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      const payouts = await payoutsOf(person.referrerId);
      expect(payouts).toMatchObject([{ amountCents: 4100 }, { amountCents: 2000 }]);
      await pay(payouts[1]);
      await waitForInbox({ to: person.email, subject: CLOSING_PAID });
      expect(await inbox({ to: person.email, subject: MORE_TO_COME })).toHaveLength(1);
    });

    it('a parte vencida que a rodada deixou para amanhã segura o repasse: nada sai sem ela', async () => {
      const person = await leavingWithParts();
      // A parcela entrou, e o casamento estava ocupado na hora de liberar.
      const skipped = (id: string) =>
        db.commission.update({
          where: { id },
          data: { receivedAt: new Date(), availableAt: new Date() },
        });
      const released = (id: string) =>
        db.commission.update({ where: { id }, data: { status: 'available' } });
      await skipped(person.parts[0].id);
      expect(await run(person.referrerId)).toMatchObject({ created: 0 });
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'waiting_commissions' });
      await released(person.parts[0].id);
      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      await pay((await payoutsOf(person.referrerId))[0]);

      // No segundo repasse, o mesmo: a última parte não fica para trás.
      await receive(person.parts[1].id);
      await skipped(person.parts[2].id);
      expect(await run(person.referrerId)).toMatchObject({ created: 0 });
      await released(person.parts[2].id);
      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      const payouts = await payoutsOf(person.referrerId);
      expect(payouts).toHaveLength(2);
      expect(payouts[0].amountCents + payouts[1].amountCents).toBe(6100);
    });

    it('526(3) - outra comissão bloqueada segura também o primeiro repasse', async () => {
      const person = await leavingWithParts({ amounts: [3100, 500] });
      const other = { where: { id: person.commissions[1].id } };
      await db.commission.update({ ...other, data: { status: 'blocked', blockReason: 'admin' } });
      expect(await run(person.referrerId)).toMatchObject({ created: 0 });
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'waiting_commissions' });
      await db.commission.update({ ...other, data: { status: 'available', blockReason: null } });
      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      expect(await payoutsOf(person.referrerId)).toMatchObject([{ amountCents: 3600 }]);
    });

    it('o saldo negativo espera as partes, que o abatem; a baixa é só do que sobrar no fim', async () => {
      const person = await leavingWithParts({ amounts: [] });
      await db.commissionAdjustment.create({
        data: { referrerId: person.referrerId, amountCents: -1500, reason: 'manual' },
      });
      expect(await run(person.referrerId)).toMatchObject({ writtenOff: 0, created: 0 });
      expect(await stateOf(person.referrerId)).toMatchObject({
        state: 'waiting_installments',
        balance: -1500,
      });
      expect(await keptEmail(person.referrerId)).not.toBeNull();
      await receive(person.parts[0].id);
      expect(await run(person.referrerId)).toMatchObject({ writtenOff: 0, created: 0 });
      await fall(person.parts[1].id);
      await fall(person.parts[2].id);
      expect(await run(person.referrerId)).toMatchObject({ writtenOff: 1, created: 0 });
      expect(await alertsOf(person.referrerId, 'closing_adjustment_written_off')).toMatchObject([
        { data: { amountCents: 500 } },
      ]);
    });

    it('o desconto depois da saída, maior que o disponível: sem baixa nem repasse até a última parte, que abate', async () => {
      const person = await leavingWithParts({ amounts: [5000] });
      await db.commissionAdjustment.create({
        data: { referrerId: person.referrerId, amountCents: -7000, reason: 'manual' },
      });
      expect(await run(person.referrerId)).toMatchObject({ writtenOff: 0, created: 0 });
      expect(await stateOf(person.referrerId)).toMatchObject({
        state: 'waiting_installments',
        balance: -2000,
      });
      expect(await keptEmail(person.referrerId)).not.toBeNull();
      for (const part of person.parts) await receive(part.id);
      expect(await run(person.referrerId)).toMatchObject({ writtenOff: 0, created: 1 });
      expect(await payoutsOf(person.referrerId)).toMatchObject([{ amountCents: 1000 }]);
    });

    it('o ajuste feito depois da saída não abre o primeiro repasse: espera a última parcela', async () => {
      const person = await leavingWithParts({ amounts: [] });
      await db.commissionAdjustment.create({
        data: { referrerId: person.referrerId, amountCents: 500, reason: 'manual' },
      });
      expect(await run(person.referrerId)).toMatchObject({ created: 0 });
      expect(await stateOf(person.referrerId)).toMatchObject({
        state: 'waiting_installments',
        balance: 500,
      });
    });

    it('disponível na saída vale pelo dia de Brasília: a liberada mais tarde no mesmo dia conta, a do dia seguinte não', async () => {
      const person = await leavingWithParts();
      // Saída às 22h de Brasília, que já é o dia seguinte em UTC.
      const leftDay = localDate({
        at: new Date(Date.now() - 3 * DAY),
        timezone: 'America/Sao_Paulo',
      });
      const leftAt = new Date(`${leftDay}T22:00:00-03:00`);
      await db.referrer.update({
        where: { id: person.referrerId },
        data: { deactivatedAt: leftAt },
      });
      const availableAt = (hours: number) =>
        db.commission.update({
          where: { id: person.commissions[0].id },
          data: { availableAt: new Date(leftAt.getTime() + hours * 3_600_000) },
        });
      await availableAt(3);
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'waiting_installments' });
      await availableAt(1);
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'ready', balance: 3100 });
    });

    it('com uma parte retida depois do primeiro repasse, o e-mail dele ainda não é o final', async () => {
      const person = await leavingWithParts();
      await run(person.referrerId);
      await db.commission.update({
        where: { id: person.parts[2].id },
        data: { status: 'held' },
      });
      await pay((await payoutsOf(person.referrerId))[0]);
      const [mail] = await waitForInbox({ to: person.email, subject: MORE_TO_COME });
      expect(await messageText({ id: mail.ID })).toContain('O que ainda for liberado');
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'waiting_commissions' });
    });

    it('com o primeiro repasse pago, nem um saldo de antes da saída abre outro no meio', async () => {
      const person = await leavingWithParts();
      await run(person.referrerId);
      await pay((await payoutsOf(person.referrerId))[0]);
      await db.commissionAdjustment.create({
        data: {
          referrerId: person.referrerId,
          amountCents: 500,
          reason: 'manual',
          createdAt: new Date(Date.now() - 20 * DAY),
        },
      });
      expect(await run(person.referrerId)).toMatchObject({ created: 0 });
      expect(await stateOf(person.referrerId)).toMatchObject({
        state: 'waiting_installments',
        balance: 500,
      });
    });

    it('as partes que caem depois do primeiro repasse encerram a conta, e o e-mail sai', async () => {
      const person = await leavingWithParts();
      await run(person.referrerId);
      await pay((await payoutsOf(person.referrerId))[0]);
      for (const part of person.parts) await fall(part.id);
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'paid', balance: 0 });
      expect(await run(person.referrerId)).toMatchObject({ created: 0, writtenOff: 0 });
      expect(await keptEmail(person.referrerId)).toBeNull();
    });
  });

  it('RN15 - cada condição que impede a criação: outro repasse aberto, chave da janela da troca, chave sem pedido, sem chave', async () => {
    // Outro repasse aberto (pedido antes de a conta sair): Alert, e o Admin vê "em conferência".
    const open = await juliana({ amounts: [6000, 3100] });
    const opened = await db.payout.create({
      data: {
        id: uuidV7(),
        referrerId: open.referrerId,
        amountCents: 6000,
        status: 'requested',
        pixKeyId: (
          await db.referrerPixKey.findFirstOrThrow({ where: { referrerId: open.referrerId } })
        ).id,
        pixKeyMasked: 'jul***@pradoassessoria.com.br',
        externalRef: randomUUID(),
        idempotencyKey: randomUUID(),
        requestedAt: new Date(),
      },
    });
    await db.commission.update({
      where: { id: open.commissions[0].id },
      data: { payoutId: opened.id },
    });
    expect(await run(open.referrerId)).toMatchObject({ created: 0, checking: 1 });
    expect(await payoutsOf(open.referrerId)).toHaveLength(1);
    expect(await stateOf(open.referrerId)).toMatchObject({
      state: 'checking',
      reason: 'open_payout',
      balance: 3100,
    });
    const [check] = await alertsOf(open.referrerId, 'closing_payout_check');
    expect(check).toMatchObject({
      status: 'open',
      entityType: 'referrer',
      data: { reason: 'open_payout', balanceCents: 3100 },
    });
    // O Alert abre uma vez só, mesmo rodando de novo (e nunca leva o documento).
    await run(open.referrerId);
    expect(await alertsOf(open.referrerId, 'closing_payout_check')).toHaveLength(1);
    expect(JSON.stringify(check.data)).not.toContain(open.taxId);

    // A chave pedida na janela de uma troca do e-mail (484(4) e L1) não paga sozinha.
    const recent = await juliana({ key: 'email_change' });
    expect(await run(recent.referrerId)).toMatchObject({ created: 0, checking: 1 });
    expect(await stateOf(recent.referrerId)).toMatchObject({
      state: 'checking',
      reason: 'recent_pix_key',
    });
    expect(await payoutsOf(recent.referrerId)).toHaveLength(0);
    expect(await alertsOf(recent.referrerId, 'closing_payout_check')).toHaveLength(1);

    // O mesmo, pela data da troca do e-mail da conta (a do suporte também grava): a chave
    // pedida 3 dias depois da troca.
    const changed = await juliana();
    await db.user.update({
      where: { id: changed.userId },
      data: { accessEmailChangedAt: new Date(Date.now() - 62 * DAY) },
    });
    await db.referrerPixKey.updateMany({
      where: { referrerId: changed.referrerId },
      data: { createdAt: new Date(Date.now() - 59 * DAY) },
    });
    expect(await stateOf(changed.referrerId)).toMatchObject({
      state: 'checking',
      reason: 'recent_pix_key',
    });
    // Uma troca de e-mail mais velha que 7 dias antes da chave não pesa: a chave veio depois.
    await db.user.update({
      where: { id: changed.userId },
      data: { accessEmailChangedAt: new Date(Date.now() - 80 * DAY) },
    });
    expect(await stateOf(changed.referrerId)).toMatchObject({ state: 'ready' });

    // S4 (471(5)): a chave criada nas 48 h antes do pedido de exclusão não paga sozinha.
    const fresh = await juliana();
    const request = await db.accountDeletionRequest.findFirstOrThrow({
      where: { userId: fresh.userId },
    });
    await db.referrerPixKey.updateMany({
      where: { referrerId: fresh.referrerId },
      data: { createdAt: new Date(request.requestedAt.getTime() - 5 * 60 * 60_000) },
    });
    expect(await stateOf(fresh.referrerId)).toMatchObject({
      state: 'checking',
      reason: 'recent_pix_key',
    });
    // ...e a que já valia antes dessas 48 h (a "chave anterior ao pedido") é a que paga.
    await db.referrerPixKey.updateMany({
      where: { referrerId: fresh.referrerId },
      data: { createdAt: new Date(request.requestedAt.getTime() - 72 * 60 * 60_000) },
    });
    expect(await run(fresh.referrerId)).toMatchObject({ created: 1 });

    // Sem chave: o saldo fica guardado, sem Alert (o Admin cadastra a chave).
    const none = await juliana({ key: 'none' });
    expect(await run(none.referrerId)).toMatchObject({ created: 0, noPixKey: 1 });
    expect(await stateOf(none.referrerId)).toMatchObject({ state: 'no_pix_key', balance: 3100 });
    expect(await alertsOf(none.referrerId, 'closing_payout_check')).toHaveLength(0);
  });

  it('RN15 (L3) - parado há 30 dias abre o Alert de encerramento parado, uma vez; o que ainda não passou de 30 dias não', async () => {
    const person = await juliana({ key: 'none' });
    const start = new Date();
    await run(person.referrerId, start);
    expect(await alertsOf(person.referrerId, 'closing_payout_stalled')).toHaveLength(0);
    await run(person.referrerId, new Date(start.getTime() + 29 * DAY));
    expect(await alertsOf(person.referrerId, 'closing_payout_stalled')).toHaveLength(0);
    await run(person.referrerId, new Date(start.getTime() + 30 * DAY + 60_000));
    const [stalled] = await alertsOf(person.referrerId, 'closing_payout_stalled');
    expect(stalled).toMatchObject({ status: 'open', data: { balanceCents: 3100 } });
    await run(person.referrerId, new Date(start.getTime() + 31 * DAY));
    expect(await alertsOf(person.referrerId, 'closing_payout_stalled')).toHaveLength(1);

    // O repasse criado e não pago também para: 30 dias depois do pedido.
    const created = await juliana();
    await run(created.referrerId, start);
    await run(created.referrerId, new Date(start.getTime() + 31 * DAY));
    expect(await alertsOf(created.referrerId, 'closing_payout_stalled')).toHaveLength(1);
  });

  describe('499(6) - o Alert de encerramento parado', () => {
    const start = new Date();
    const after = (days: number) => new Date(start.getTime() + days * DAY + 60_000);
    const stalledOf = (referrerId: string) =>
      db.alert.findMany({
        where: { type: 'closing_payout_stalled', entityId: referrerId },
        orderBy: { createdAt: 'asc' },
      });
    const resolve = (referrerId: string) =>
      db.alert.updateMany({
        where: { type: 'closing_payout_stalled', entityId: referrerId },
        data: { status: 'resolved', resolvedAt: new Date() },
      });

    it('resolvido pelo Admin, não reabre na mesma espera; numa espera nova, abre de novo', async () => {
      const person = await juliana({ key: 'none' });
      await run(person.referrerId, after(0));
      await run(person.referrerId, after(31));
      expect(await stalledOf(person.referrerId)).toHaveLength(1);
      await resolve(person.referrerId);

      await run(person.referrerId, after(32));
      await run(person.referrerId, after(70));
      expect(await stalledOf(person.referrerId)).toMatchObject([{ status: 'resolved' }]);

      // A espera acaba (a comissão voltou a aguardar) e outra começa.
      const own = { where: { referrerId: person.referrerId } };
      await db.commission.updateMany({ ...own, data: { status: 'pending' } });
      await run(person.referrerId, after(71));
      await db.commission.updateMany({ ...own, data: { status: 'available' } });
      await run(person.referrerId, after(72));
      await run(person.referrerId, after(101));
      expect(await stalledOf(person.referrerId)).toHaveLength(1);
      await run(person.referrerId, after(103));
      expect(await stalledOf(person.referrerId)).toMatchObject([
        { status: 'resolved' },
        { status: 'open' },
      ]);
    });

    it('o repasse criado e não pago, resolvido pelo Admin, também não reabre', async () => {
      const person = await juliana();
      await run(person.referrerId, after(0));
      await run(person.referrerId, after(31));
      await resolve(person.referrerId);
      await run(person.referrerId, after(32));
      expect(await stalledOf(person.referrerId)).toMatchObject([{ status: 'resolved' }]);
    });

    it('a comissão bloqueada há mais de 30 dias também abre, uma vez por bloqueio, com o valor parado', async () => {
      const person = await juliana({ amounts: [3100, 4000] });
      const { id } = person.commissions[0];
      const block = () =>
        db.commission.update({ where: { id }, data: { status: 'blocked', blockReason: 'admin' } });
      await block();

      await run(person.referrerId, after(29));
      expect(await stalledOf(person.referrerId)).toHaveLength(0);
      await run(person.referrerId, after(31));
      // A bloqueada e o saldo que espera por ela.
      expect(await stalledOf(person.referrerId)).toMatchObject([
        { status: 'open', data: { balanceCents: 7100 } },
      ]);
      await resolve(person.referrerId);
      await run(person.referrerId, after(32));
      expect(await stalledOf(person.referrerId)).toHaveLength(1);

      await db.commission.update({ where: { id }, data: { status: 'pending', blockReason: null } });
      await block();
      await run(person.referrerId, after(33));
      expect(await stalledOf(person.referrerId)).toHaveLength(2);
    });

    it('a data do bloqueio não anda quando a comissão já bloqueada é regravada; desbloquear a limpa', async () => {
      const person = await juliana();
      const { id } = person.commissions[0];
      const write = async (status: 'blocked' | 'pending') =>
        (
          await db.commission.update({
            where: { id },
            data: { status, blockReason: status === 'blocked' ? 'admin' : null },
          })
        ).blockedAt;
      const blockedAt = await write('blocked');
      expect(blockedAt).not.toBeNull();
      expect(await write('blocked')).toEqual(blockedAt);
      expect(await write('pending')).toBeNull();
    });

    it('a comissão só aguardando a liberação, ou a bloqueada de uma conta ativa, não abre', async () => {
      const waiting = await juliana();
      await db.commission.updateMany({
        where: { referrerId: waiting.referrerId },
        data: { status: 'pending' },
      });
      const active = await juliana({ close: false });
      await db.commission.updateMany({
        where: { referrerId: active.referrerId },
        data: { status: 'blocked', blockReason: 'admin' },
      });
      for (const { referrerId } of [waiting, active]) {
        await run(referrerId, after(40));
        expect(await stalledOf(referrerId)).toHaveLength(0);
      }
    });
  });

  it('RN15 - saldo negativo é baixado, com Alert e log, antes de criar o repasse; sem saldo não cria nada', async () => {
    const person = await juliana({ amounts: [] });
    await db.commissionAdjustment.create({
      data: { referrerId: person.referrerId, amountCents: -2000, reason: 'manual' },
    });
    expect(await stateOf(person.referrerId)).toMatchObject({ state: 'negative', balance: -2000 });

    expect(await run(person.referrerId)).toMatchObject({ writtenOff: 1, created: 0 });
    expect(await payoutsOf(person.referrerId)).toHaveLength(0);
    const adjustments = await db.commissionAdjustment.findMany({
      where: { referrerId: person.referrerId },
      orderBy: { createdAt: 'asc' },
    });
    expect(adjustments.map((a) => a.amountCents)).toEqual([-2000, 2000]);
    expect(adjustments[1]).toMatchObject({ reason: 'manual', note: 'closing_write_off' });
    expect(await alertsOf(person.referrerId, 'closing_adjustment_written_off')).toMatchObject([
      { status: 'open', data: { amountCents: 2000 } },
    ]);
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'referrer.closing_adjustment_written_off', entityId: person.referrerId },
    });
    expect(await stateOf(person.referrerId)).toMatchObject({ state: 'empty', balance: 0 });
    expect(await run(person.referrerId)).toMatchObject({ writtenOff: 0, created: 0 });
    expect(await alertsOf(person.referrerId, 'closing_adjustment_written_off')).toHaveLength(1);
  });

  it('RN15 - o desconto de um estorno depois de liberar entra no saldo do repasse (um repasse só, com o ajuste)', async () => {
    const person = await juliana({ amounts: [5000, 3000] });
    await db.commissionAdjustment.create({
      data: { referrerId: person.referrerId, amountCents: -1500, reason: 'manual' },
    });
    await run(person.referrerId);
    const [payout] = await payoutsOf(person.referrerId);
    expect(payout).toMatchObject({ amountCents: 6500, isClosing: true });
    expect(await db.commissionAdjustment.count({ where: { payoutId: payout.id } })).toBe(1);
  });

  it('RN15 - o Pix que falha volta o saldo a guardado (o repasse segue aberto) e o e-mail só sai com o pago de fato; recusar devolve o saldo, sem e-mail', async () => {
    const person = await juliana({ amounts: [4000] });
    await run(person.referrerId);
    const [payout] = await payoutsOf(person.referrerId);
    const adminId = (await staffAdmin()).userId;
    await worker.get(PayPayout).execute({
      payoutId: payout.id,
      adminUserId: adminId,
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    await until(
      () =>
        app.get(LocalGatewayStore).transferByReference({ externalReference: payout.externalRef }),
      (value) => value !== null,
    );
    expectStatus(
      await devPaymentEvent({ app, paymentId: payout.externalRef, event: 'payout-failed' }),
      200,
    );
    expect(await db.payout.findUniqueOrThrow({ where: { id: payout.id } })).toMatchObject({
      status: 'requested',
      lastError: 'pix_key_not_found',
    });
    // Falhou: o e-mail do encerramento continua guardado.
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } }))
        .closingEmailEncrypted,
    ).not.toBeNull();

    // Recusar (pelo Admin, depois da lápide): o saldo volta, e nenhum e-mail sai (499(2)): não há
    // o que a pessoa faça no app, e quem resolve é o Admin.
    await app.get(RejectPayout).execute({
      payoutId: payout.id,
      adminUserId: adminId,
      reason: 'Chave informada errada',
      now: new Date(),
    });
    expect(await db.payout.findUniqueOrThrow({ where: { id: payout.id } })).toMatchObject({
      status: 'rejected',
    });
    expect(
      await db.commission.findUniqueOrThrow({ where: { id: person.commissions[0].id } }),
    ).toMatchObject({ payoutId: null, status: 'available' });
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } }))
        .closingEmailEncrypted,
    ).not.toBeNull();
    await settle(); // o envio é depois do commit
    expect(await inbox({ to: person.email, subject: 'Repasse recusado' })).toHaveLength(0);
    // A rotina não recria o repasse recusado com a mesma chave, rodada após rodada (RN15).
    expect(await stateOf(person.referrerId)).toMatchObject({
      state: 'checking',
      reason: 'rejected_payout',
      balance: 4000,
    });
    expect(await run(person.referrerId)).toMatchObject({ created: 0, checking: 1 });
    expect(await alertsOf(person.referrerId, 'closing_payout_check')).toMatchObject([
      { status: 'open', data: { reason: 'rejected_payout', balanceCents: 4000 } },
    ]);
    expect(await run(person.referrerId, new Date(Date.now() + DAY))).toMatchObject({ created: 0 });
    expect(await payoutsOf(person.referrerId)).toHaveLength(1);
    // O Admin cadastra a chave certa: a nova destrava e o saldo vira outro repasse.
    await admin(
      (await staffAdmin()).cookie,
      'post',
      `/referrers/${person.referrerId}/closing-pix-key`,
      {
        keyType: 'email',
        key: 'chave.certa@prado.com.br',
        taxId: person.taxId,
        reason: 'Chave corrigida com a Juliana',
      },
    ).expect(201);
    expect(await run(person.referrerId)).toMatchObject({ created: 1 });
    expect(await payoutsOf(person.referrerId)).toHaveLength(2);
  });

  it('RN15 - o Pix sai mesmo sem e-mail guardado: o pago fica, só o aviso não sai (a transação não desfaz)', async () => {
    const person = await juliana({ amounts: [4000], keepEmail: false });
    await run(person.referrerId);
    const [payout] = await payoutsOf(person.referrerId);
    await worker.get(PayPayout).execute({
      payoutId: payout.id,
      adminUserId: (await staffAdmin()).userId,
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    await worker.get(SendPayoutTransfer).execute({ payoutId: payout.id, now: new Date() });
    expectStatus(
      await devPaymentEvent({ app, paymentId: payout.externalRef, event: 'payout-paid' }),
      200,
    );
    expect(await db.payout.findUniqueOrThrow({ where: { id: payout.id } })).toMatchObject({
      status: 'paid',
    });
    await settle();
    for (const subject of ['Repasse pago', CLOSING_PAID])
      expect(await inbox({ to: person.email, subject })).toHaveLength(0);
  });

  describe('o repasse comum que estava aberto quando a pessoa saiu (499(1) a (3))', () => {
    const keptEmail = async (referrerId: string) =>
      (await db.referrer.findUniqueOrThrow({ where: { id: referrerId } })).closingEmailEncrypted;

    /** O Pagar do Admin, até o Pix chegar ao gateway. */
    async function sendPix({ id, externalRef }: { id: string; externalRef: string }) {
      await worker.get(PayPayout).execute({
        payoutId: id,
        adminUserId: (await staffAdmin()).userId,
        idempotencyKey: randomUUID(),
        now: new Date(),
      });
      await until(
        () => app.get(LocalGatewayStore).transferByReference({ externalReference: externalRef }),
        (value) => value !== null,
      );
    }

    /** Juliana com um repasse comum de R$ 60,00 (as comissões dadas) e, depois, a conta excluída. */
    async function leavingWithPayout({
      processing,
      later = [],
    }: {
      processing: boolean;
      /** Comissões fora do repasse, ainda a liberar. */
      later?: number[];
    }) {
      const person = await juliana({ amounts: [6000, ...later], close: false });
      const [inPayout, ...waiting] = person.commissions;
      const key = await db.referrerPixKey.findFirstOrThrow({
        where: { referrerId: person.referrerId },
      });
      const payout = await db.payout.create({
        data: {
          id: uuidV7(),
          referrerId: person.referrerId,
          amountCents: 6000,
          status: 'requested',
          requestedAt: new Date(),
          pixKeyId: key.id,
          pixKeyMasked: key.keyMasked,
          externalRef: randomUUID(),
          idempotencyKey: randomUUID(),
        },
      });
      await db.commission.update({ where: { id: inPayout.id }, data: { payoutId: payout.id } });
      await db.commission.updateMany({
        where: { id: { in: waiting.map(({ id }) => id) } },
        data: { status: 'pending' },
      });
      if (processing) await sendPix(payout);
      await closeAccount({ referrerId: person.referrerId, userId: person.userId, keepEmail: true });
      return { ...person, payout };
    }
    const pixPaid = async (externalRef: string) =>
      expectStatus(
        await devPaymentEvent({ app, paymentId: externalRef, event: 'payout-paid' }),
        200,
      );

    it('499(1) - pago depois da lápide, o e-mail 12 vai ao endereço guardado, no lugar do "Repasse pago"', async () => {
      const person = await leavingWithPayout({ processing: true });

      await pixPaid(person.payout.externalRef);

      expect(await waitForInbox({ to: person.email, subject: CLOSING_PAID })).toHaveLength(1);
      expect(await inbox({ to: person.email, subject: 'Repasse pago' })).toHaveLength(0);
    });

    it('499(1) e (2) - com o acesso removido e a lápide ainda esperando uma trava, vale o mesmo', async () => {
      /** A conta ainda com nome e e-mail; só o indicador já está inativo. */
      const waitingLock = async (processing: boolean) => {
        const person = await leavingWithPayout({ processing });
        await db.user.update({
          where: { id: person.userId },
          data: { status: 'active', deletedAt: null, email: person.email, name: 'Juliana Prado' },
        });
        return person;
      };
      const paid = await waitingLock(true);
      const rejected = await waitingLock(false);

      await pixPaid(paid.payout.externalRef);
      await app.get(RejectPayout).execute({
        payoutId: rejected.payout.id,
        adminUserId: (await staffAdmin()).userId,
        reason: 'A conta foi excluída',
        now: new Date(),
      });

      const [mail] = await waitForInbox({ to: paid.email, subject: CLOSING_PAID });
      expect(await messageText({ id: mail.ID })).toContain('Olá, Juliana.');
      expect(await inbox({ to: paid.email, subject: 'Repasse pago' })).toHaveLength(0);
      await settle();
      expect(await inbox({ to: rejected.email, subject: 'Repasse recusado' })).toHaveLength(0);
    });

    it('499(3) - sem outro saldo, a rotina não apaga o endereço com o repasse aberto; o pago apaga', async () => {
      const person = await leavingWithPayout({ processing: true });
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'empty', balance: 0 });

      await run(person.referrerId);
      expect(await keptEmail(person.referrerId)).not.toBeNull();

      await pixPaid(person.payout.externalRef);
      expect(await waitForInbox({ to: person.email, subject: CLOSING_PAID })).toHaveLength(1);
      expect(await keptEmail(person.referrerId)).toBeNull();
    });

    describe('503 - com saldo negativo, a baixa espera o repasse fechar', () => {
      const adjustmentsOf = async (referrerId: string) =>
        (
          await db.commissionAdjustment.findMany({
            where: { referrerId },
            orderBy: { createdAt: 'asc' },
          })
        ).map(({ amountCents, note }) => ({ amountCents, note }));

      /** O repasse de R$ 60,00 aberto, um desconto de R$ 20,00 e uma rodada da rotina. */
      async function owingWithPayout({ processing }: { processing: boolean }) {
        const person = await leavingWithPayout({ processing });
        await db.commissionAdjustment.create({
          data: { referrerId: person.referrerId, amountCents: -2000, reason: 'manual' },
        });
        expect(await run(person.referrerId)).toMatchObject({ writtenOff: 0, checking: 1 });
        expect(await stateOf(person.referrerId)).toEqual({
          state: 'checking',
          reason: 'open_payout',
          balance: -2000,
        });
        expect(await adjustmentsOf(person.referrerId)).toHaveLength(1);
        expect(await keptEmail(person.referrerId)).not.toBeNull();
        return person;
      }

      it('pago: o e-mail 12 sai e a rodada seguinte dá baixa do negativo', async () => {
        const person = await owingWithPayout({ processing: true });

        await pixPaid(person.payout.externalRef);
        expect(await waitForInbox({ to: person.email, subject: CLOSING_PAID })).toHaveLength(1);

        expect(await run(person.referrerId)).toMatchObject({ writtenOff: 1 });
        expect(await adjustmentsOf(person.referrerId)).toEqual([
          { amountCents: -2000, note: null },
          { amountCents: 2000, note: 'closing_write_off' },
        ]);
        expect(await keptEmail(person.referrerId)).toBeNull();
        expect(await payoutsOf(person.referrerId)).toHaveLength(1);
      });

      it('recusado: as comissões voltam, o desconto vale sobre elas e o encerramento paga a diferença', async () => {
        const person = await owingWithPayout({ processing: false });

        await app.get(RejectPayout).execute({
          payoutId: person.payout.id,
          adminUserId: (await staffAdmin()).userId,
          reason: 'A conta foi excluída',
          now: new Date(),
        });
        expect(await run(person.referrerId)).toMatchObject({ created: 1, writtenOff: 0 });

        const closing = await db.payout.findFirstOrThrow({
          where: { referrerId: person.referrerId, isClosing: true },
        });
        expect(closing.amountCents).toBe(4000);
        expect(await adjustmentsOf(person.referrerId)).toEqual([
          { amountCents: -2000, note: null },
        ]);
        await sendPix(closing);
        await pixPaid(closing.externalRef);
        expect(await waitForInbox({ to: person.email, subject: CLOSING_PAID })).toHaveLength(1);
        expect(await keptEmail(person.referrerId)).toBeNull();
      });
    });

    it('499(3) - pago com outra comissão ainda a liberar, o endereço continua para o encerramento', async () => {
      const person = await leavingWithPayout({ processing: true, later: [3100] });

      await pixPaid(person.payout.externalRef);
      // O texto final só vai no último repasse.
      expect(await waitForInbox({ to: person.email, subject: MORE_TO_COME })).toHaveLength(1);
      await run(person.referrerId);
      expect(await keptEmail(person.referrerId)).not.toBeNull();
    });

    it('499(2) - recusado, o saldo volta, nenhum e-mail sai, e o encerramento criado em seguida é pago com o e-mail 12', async () => {
      const person = await leavingWithPayout({ processing: false });

      await run(person.referrerId);
      await app.get(RejectPayout).execute({
        payoutId: person.payout.id,
        adminUserId: (await staffAdmin()).userId,
        reason: 'A conta foi excluída',
        now: new Date(),
      });

      await settle();
      expect(await inbox({ to: person.email, subject: 'Repasse recusado' })).toHaveLength(0);
      expect(await stateOf(person.referrerId)).toMatchObject({ state: 'ready', balance: 6000 });

      expect(await keptEmail(person.referrerId)).not.toBeNull();

      expect(await run(person.referrerId)).toMatchObject({ created: 1 });
      const closing = await db.payout.findFirstOrThrow({
        where: { referrerId: person.referrerId, isClosing: true },
      });
      expect(closing.amountCents).toBe(6000);
      await sendPix(closing);
      await pixPaid(closing.externalRef);
      expect(await waitForInbox({ to: person.email, subject: CLOSING_PAID })).toHaveLength(1);
      expect(await keptEmail(person.referrerId)).toBeNull();
    });
  });

  it('RN15 - dois jobs ao mesmo tempo criam um repasse só', async () => {
    const person = await juliana({ amounts: [3100] });
    const results = await Promise.all([run(person.referrerId), run(person.referrerId)]);
    expect(results.reduce((sum, tally) => sum + tally.created, 0)).toBe(1);
    expect(await payoutsOf(person.referrerId)).toHaveLength(1);
  });

  it('RN15 - a segunda rodada espera a trava da primeira e, solta, acha o repasse já criado', async () => {
    const person = await juliana({ amounts: [3100] });
    const connect = async () => {
      const client = new Client({ connectionString: process.env.DATABASE_BACKOFFICE_URL });
      await client.connect();
      return client;
    };
    const [first, second] = [await connect(), await connect()];
    const close = async (client: Client) =>
      (
        await client.query<{ result: string }>(
          `SELECT result FROM close_referrer_balance($1, $2, $3, $4, now())`,
          [person.referrerId, uuidV7(), randomUUID(), randomUUID()],
        )
      ).rows[0].result;
    try {
      const { rows } = await second.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
      await first.query('BEGIN');
      expect(await close(first)).toBe('created');

      const waiting = close(second);
      waiting.catch(() => undefined); // a falha aparece no expect abaixo
      await until(
        async () =>
          (
            await owner.query<{ wait: string | null }>(
              `SELECT wait_event_type AS wait FROM pg_stat_activity WHERE pid = $1`,
              [rows[0].pid],
            )
          ).rows[0].wait,
        (wait) => wait === 'Lock',
      );
      await first.query('COMMIT');

      expect(await waiting).toBe('created_open');
      expect(await payoutsOf(person.referrerId)).toHaveLength(1);
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('RN15 - o Admin cadastra a chave do saldo guardado, conferindo o CPF; a rotina cria o repasse; erros do contrato', async () => {
    const root = await staffAdmin();
    const support = await staffUser({ app, role: 'support' });
    const person = await juliana({ key: 'none' });
    await run(person.referrerId);
    const body = {
      keyType: 'email',
      key: 'juliana.nova@prado.com.br',
      taxId: person.taxId,
      reason: 'Juliana mandou a chave pelo privacidade@',
    };
    const url = `/referrers/${person.referrerId}/closing-pix-key`;

    expect((await admin(support.cookie, 'post', url, body).expect(403)).body.error).toBe(
      'ACTION_NOT_ALLOWED',
    );
    // CPF errado: 422 e nada muda; o log guarda a falha, sem o número.
    const wrong = await admin(root.cookie, 'post', url, { ...body, taxId: randomCpf() }).expect(
      422,
    );
    expect(wrong.body.error).toBe('CHECKS_FAILED');
    expect(await db.referrerPixKey.count({ where: { referrerId: person.referrerId } })).toBe(0);
    const failed = await db.applicationLog.findFirstOrThrow({
      where: { action: 'referrer.closing_pix_key_checks_failed', entityId: person.referrerId },
    });
    expect(JSON.stringify(failed.data)).not.toMatch(/\d{11}/);

    const created = await admin(root.cookie, 'post', url, body).expect(201);
    expect(created.body).toEqual({ pixKeyMasked: expect.stringContaining('***') });
    expect(created.body.pixKeyMasked).not.toContain('juliana.nova@prado.com.br');
    const log = await db.applicationLog.findFirstOrThrow({
      where: { action: 'referrer.closing_pix_key_set', entityId: person.referrerId },
    });
    expect(log).toMatchObject({ actorUserId: root.userId, data: { reason: body.reason } });

    // A chave vale já; a rotina cria o repasse com ela.
    expect(await run(person.referrerId)).toMatchObject({ created: 1 });
    const [payout] = await payoutsOf(person.referrerId);
    expect(payout.pixKeyMasked).toBe(created.body.pixKeyMasked);
    // Com o repasse aberto, nova chave: 409 PAYOUT_OPEN.
    expect((await admin(root.cookie, 'post', url, body).expect(409)).body.error).toBe(
      'PAYOUT_OPEN',
    );
  });

  it('RN15 - cadastrar a chave: 409 NOT_CLOSING na conta ativa, CHECKS_REQUIRED sem documento, 404 sem o indicador, e a chave antiga fica substituída', async () => {
    const root = await staffAdmin();
    const active = await juliana({ close: false });
    const body = {
      keyType: 'email',
      key: 'juliana.nova@prado.com.br',
      taxId: active.taxId,
      reason: 'Juliana mandou a chave pelo privacidade@',
    };
    expect(
      (
        await admin(
          root.cookie,
          'post',
          `/referrers/${active.referrerId}/closing-pix-key`,
          body,
        ).expect(409)
      ).body.error,
    ).toBe('NOT_CLOSING');
    expect(
      (
        await admin(root.cookie, 'post', `/referrers/${randomUUID()}/closing-pix-key`, body).expect(
          404,
        )
      ).body.error,
    ).toBe('REFERRER_NOT_FOUND');

    const noDocument = await juliana({ key: 'none' });
    await db.referrer.update({
      where: { id: noDocument.referrerId },
      data: { taxIdType: null, taxIdEncrypted: null, taxIdHash: null, taxIdHashVersion: null },
    });
    expect(
      (
        await admin(
          root.cookie,
          'post',
          `/referrers/${noDocument.referrerId}/closing-pix-key`,
          body,
        ).expect(422)
      ).body.error,
    ).toBe('CHECKS_REQUIRED');

    // Chave que já valia (da recusa de um repasse, por exemplo): a nova a substitui.
    const wrongKey = await juliana({ amounts: [4000] });
    await db.referrerPixKey.updateMany({
      where: { referrerId: wrongKey.referrerId },
      data: { activationCause: 'email_change' },
    });
    await run(wrongKey.referrerId);
    expect(await stateOf(wrongKey.referrerId)).toMatchObject({ reason: 'recent_pix_key' });
    await admin(root.cookie, 'post', `/referrers/${wrongKey.referrerId}/closing-pix-key`, {
      ...body,
      taxId: wrongKey.taxId,
    }).expect(201);
    const keys = await db.referrerPixKey.findMany({
      where: { referrerId: wrongKey.referrerId },
      orderBy: { createdAt: 'asc' },
    });
    expect(keys.map((k) => k.status)).toEqual(['replaced', 'active']);
    expect(await run(wrongKey.referrerId)).toMatchObject({ created: 1 });
  });

  it.each([
    ['com a lápide', true],
    ['com o acesso já removido e a lápide esperando uma trava', false],
  ])(
    '499(5) - conta excluída, %s: Bloquear e Corrigir o documento são 403 ACTION_NOT_ALLOWED, e nada muda',
    async (_, tombstoned) => {
      const person = await juliana();
      if (!tombstoned)
        await db.user.update({
          where: { id: person.userId },
          data: { status: 'active', deletedAt: null, email: person.email },
        });
      const before = await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } });
      const { cookie } = await staffAdmin();
      const path = `/referrers/${person.referrerId}`;

      const block = await admin(cookie, 'post', `${path}/block`, { reason: 'Suspeita de fraude' });
      const document = await admin(cookie, 'put', `${path}/document`, {
        taxIdType: 'cpf',
        taxId: randomCpf(),
        reason: 'CPF digitado errado',
      });

      for (const { status, body } of [block, document])
        expect({ status, error: (body as { error: string }).error }).toEqual({
          status: 403,
          error: 'ACTION_NOT_ALLOWED',
        });
      expect(await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } })).toEqual(
        before,
      );
      expect((await db.user.findUniqueOrThrow({ where: { id: person.userId } })).status).toBe(
        tombstoned ? 'deleted' : 'active',
      );
    },
  );

  it('RN15 - o Admin vê o encerramento no indicador e "em conferência" na aba Repasses; o suporte não vê o dinheiro', async () => {
    const root = await staffAdmin();
    const support = await staffUser({ app, role: 'support' });
    const person = await juliana({ key: 'email_change' });
    await run(person.referrerId);
    const detail = await admin(
      root.cookie,
      'get',
      `/referrers/${person.referrerId}?tab=commissions`,
    ).expect(200);
    expect(detail.body.referrer.closing).toMatchObject({
      state: 'checking',
      reason: 'recent_pix_key',
      balanceCents: 3100,
      stalledSince: null,
    });
    // Com o nome ainda na linha, como antes da lápide: o nulo vem do status (Conta RN11).
    const { userId } = await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } });
    await db.user.update({
      where: { id: userId },
      data: { name: 'Juliana Prado', email: `antes.da.lapide.${userId}@kore.local` },
    });
    const list = await admin(root.cookie, 'get', '/payouts?status=requested').expect(200);
    expect(list.body.closingChecks).toContainEqual(
      expect.objectContaining({
        referrerId: person.referrerId,
        name: null,
        accountDeleted: true,
        state: 'checking',
        reason: 'recent_pix_key',
        balanceCents: 3100,
      }),
    );
    const seen = await admin(
      support.cookie,
      'get',
      `/referrers/${person.referrerId}?tab=commissions`,
    ).expect(200);
    expect(seen.body.referrer).not.toHaveProperty('closing');
    expect(seen.body.referrer).not.toHaveProperty('pixKeyMasked');

    // Depois do repasse criado, o Admin vê a linha com `closing: true`.
    const ready = await juliana();
    await run(ready.referrerId);
    const queue = await admin(
      root.cookie,
      'get',
      `/payouts?status=requested&referrerId=${ready.referrerId}`,
    ).expect(200);
    expect(queue.body.items).toMatchObject([{ closing: true, amountCents: 3100 }]);
    expect(queue.body.closingChecks).toEqual([]);
    // A aba Repasses da ficha também diz que o repasse é de encerramento (496(4)).
    const tab = await admin(
      root.cookie,
      'get',
      `/referrers/${ready.referrerId}?tab=payouts`,
    ).expect(200);
    expect(tab.body.payouts.items).toMatchObject([{ closing: true, amountCents: 3100 }]);
  });

  it('RN15 - o Release do Admin num repasse de encerramento retido vale para o inativo e sem o mínimo', async () => {
    const root = await staffAdmin();
    const person = await juliana({ amounts: [3100] });
    await run(person.referrerId);
    const [payout] = await payoutsOf(person.referrerId);
    await db.payout.update({
      where: { id: payout.id },
      data: { status: 'held', holdReason: 'refund' },
    });
    const released = await admin(root.cookie, 'post', `/payouts/${payout.id}/release`).expect(200);
    expect(released.body).toEqual({ status: 'requested', amountCents: 3100 });
  });

  it('RN16 - o recadastro com o mesmo CPF entra sem erro, sem herdar nada, e abre o Alert de possível retorno sem o documento; dois ativos com o mesmo CPF seguem recusados', async () => {
    const root = await staffAdmin();
    const gone = await juliana({ amounts: [3100] });
    const taxId = gone.taxId;

    // Outra conta, a mesma pessoa: o cadastro do documento é aceito.
    const back = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const backReferrer = await db.referrer.findUniqueOrThrow({ where: { userId: back.userId } });
    const cookie = await openSession({ app, userId: back.userId });
    const set = await http()
      .put('/v1/me/referrer/tax-id')
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .send({ taxIdType: 'cpf', taxId });
    expect(set.status).toBeLessThan(300);

    expect(await db.commission.count({ where: { referrerId: backReferrer.id } })).toBe(0);
    expect(await db.payout.count({ where: { referrerId: backReferrer.id } })).toBe(0);
    const [alert] = await alertsOf(backReferrer.id, 'referrer_possible_return');
    expect(alert).toMatchObject({
      status: 'open',
      entityType: 'referrer',
      data: { previousReferrerId: gone.referrerId, previousUserId: gone.userId },
    });
    // Sem o documento, por nenhum campo.
    expect(JSON.stringify(alert)).not.toContain(taxId);
    expect(JSON.stringify(alert)).not.toContain(
      app.get<TaxIdHasher>(TAX_ID_HASHER).digest({ taxId }).hash,
    );
    // O Admin lê o alerta com o nome da pessoa do recadastro e o id da conta anterior.
    const alerts = await admin(root.cookie, 'get', '/alerts?status=open').expect(200);
    expect(JSON.stringify(alerts.body)).not.toContain(taxId);

    // Um terceiro ativo com o mesmo CPF: 409 TAX_ID_IN_USE, como antes.
    const third = await seedReferrer({ db, kind: 'planner', name: 'Outra Pessoa' });
    const thirdCookie = await openSession({ app, userId: third.userId });
    const refused = await http()
      .put('/v1/me/referrer/tax-id')
      .set('Cookie', thirdCookie)
      .set('Origin', ORIGIN)
      .send({ taxIdType: 'cpf', taxId });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('TAX_ID_IN_USE');
    // O de quem saiu segue com o hash (o prazo fiscal) e com o saldo dele.
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: gone.referrerId } })).taxIdHash,
    ).not.toBeNull();
    expect(await run(gone.referrerId)).toMatchObject({ created: 1 });
  });

  it('484(7) - o /me devolve o saldo guardado do vendedor (disponível, aguardando e ajustes) e nulo para a cerimonialista', async () => {
    const seller = await seedReferrer({ db, kind: 'seller', name: 'Vitor Vendedor' });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId: seller.userId } });
    const cookie = await openSession({ app, userId: seller.userId });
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
    await db.commission.update({
      where: { paymentId_installmentNumber: { paymentId, installmentNumber: 1 } },
      data: { amountCents: 2500 },
    });
    await db.commissionAdjustment.create({
      data: { referrerId: referrer.id, amountCents: -500, reason: 'manual' },
    });
    const me = await http().get('/v1/me').set('Cookie', cookie).expect(200);
    expect(me.body.referrer).toEqual({
      kind: 'seller',
      referralCode: seller.referralCode,
      balanceCents: 2000,
    });
    const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const plannerMe = await http()
      .get('/v1/me')
      .set('Cookie', await openSession({ app, userId: planner.userId }))
      .expect(200);
    expect(plannerMe.body.referrer.balanceCents).toBeNull();
  });

  /** A chave que o pagamento pagaria: a que já valia (de 60 dias atrás) e uma nova em carência. */
  async function pendingKey({ referrerId, status }: { referrerId: string; status: string }) {
    return db.referrerPixKey.create({
      data: {
        id: uuidV7(),
        referrerId,
        keyType: 'email',
        keyEncrypted: await app.get<FieldCipher>(FIELD_CIPHER).encrypt({
          plaintext: 'nova@pradoassessoria.com.br',
          context: PIX_KEY_CONTEXT,
        }),
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'nov***@pradoassessoria.com.br',
        status: status as never,
        activeFrom: new Date(Date.now() + 5 * DAY),
        confirmedAt: new Date(),
      },
    });
  }
  const dayToday = () => localDate({ at: new Date(), timezone: DEFAULT_TIMEZONE });
  const ask = (cookie: string, email: string) =>
    http()
      .post('/v1/me/deletion')
      .set('Origin', ORIGIN)
      .set(
        'X-Forwarded-For',
        `198.54.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
      )
      .set('Cookie', cookie)
      .send({ email });

  it('471(5) S4 / 484(8) - a exclusão inteira até o repasse: o pedido desfaz a troca de chave em carência (a anterior vale), o e-mail é guardado cifrado pela lápide, o Pix paga a chave anterior e o e-mail é apagado', async () => {
    const person = await juliana({ amounts: [3100], close: false });
    const pending = await pendingKey({
      referrerId: person.referrerId,
      status: 'pending_activation',
    });
    const cookie = await openSession({ app, userId: person.userId });
    await ask(cookie, person.email).expect(200);

    // O pedido desfaz a troca em carência e a que nem foi confirmada, com log; a anterior vale.
    for (const key of [pending]) {
      expect(await db.referrerPixKey.findUniqueOrThrow({ where: { id: key.id } })).toMatchObject({
        status: 'canceled',
      });
    }
    expect(
      await db.applicationLog.count({
        where: {
          action: 'referrer.pix_key_canceled_by_deletion',
          entityId: person.referrerId,
        },
      }),
    ).toBe(1);
    // A rotina que ativa chaves vencidas, anos depois, não a traz de volta.
    await db.$queryRaw`SELECT activate_due_referrer_pix_keys(${new Date(Date.now() + 30 * DAY)}::timestamptz)`;
    expect(
      (
        await db.referrerPixKey.findMany({
          where: { referrerId: person.referrerId, status: 'active' },
        })
      ).map((key) => key.keyMasked),
    ).toEqual(['jul***@pradoassessoria.com.br']);

    // Os 7 dias passam; a rotina da exclusão tira o acesso, guarda o e-mail e põe a lápide.
    await owner.query(
      `UPDATE account_deletion_requests SET access_ends_on = $2::date
       WHERE user_id = $1 AND status = 'scheduled'`,
      [person.userId, dayToday()],
    );
    await worker.get(ExecuteAccountDeletions).execute({ now: new Date() });
    expect(await db.user.findUniqueOrThrow({ where: { id: person.userId } })).toMatchObject({
      status: 'deleted',
      email: null,
    });
    const kept = await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } });
    expect(kept.status).toBe('inactive');
    expect(kept.closingEmailEncrypted).not.toBeNull();
    expect(kept.closingEmailEncrypted).not.toContain(person.email);
    expect(
      await app.get<FieldCipher>(FIELD_CIPHER).decrypt({
        ciphertext: kept.closingEmailEncrypted!,
        context: CLOSING_EMAIL_CONTEXT,
      }),
    ).toBe(person.email);

    // A chave anterior ao pedido paga; o repasse sai para ela, e o pago apaga o e-mail.
    expect(await run(person.referrerId, new Date(Date.now() + DAY))).toMatchObject({ created: 1 });
    const [payout] = await payoutsOf(person.referrerId);
    expect(payout).toMatchObject({
      amountCents: 3100,
      pixKeyMasked: 'jul***@pradoassessoria.com.br',
    });
    await worker.get(PayPayout).execute({
      payoutId: payout.id,
      adminUserId: (await staffAdmin()).userId,
      idempotencyKey: randomUUID(),
      now: new Date(),
    });
    await until(
      () =>
        app.get(LocalGatewayStore).transferByReference({ externalReference: payout.externalRef }),
      (value) => value !== null,
    );
    expectStatus(
      await devPaymentEvent({ app, paymentId: payout.externalRef, event: 'payout-paid' }),
      200,
    );
    expect(await waitForInbox({ to: person.email, subject: CLOSING_PAID })).toHaveLength(1);
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: person.referrerId } }))
        .closingEmailEncrypted,
    ).toBeNull();
  });

  it('484(4) - a lápide só guarda o e-mail de quem ainda tem o que receber', async () => {
    const poor = await juliana({ amounts: [], close: false });
    await ask(await openSession({ app, userId: poor.userId }), poor.email).expect(200);
    await owner.query(
      `UPDATE account_deletion_requests SET access_ends_on = $2::date WHERE user_id = $1`,
      [poor.userId, dayToday()],
    );
    await worker.get(ExecuteAccountDeletions).execute({ now: new Date() });
    expect(await db.user.findUniqueOrThrow({ where: { id: poor.userId } })).toMatchObject({
      status: 'deleted',
    });
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: poor.referrerId } }))
        .closingEmailEncrypted,
    ).toBeNull();
  });

  it('484(4) - o e-mail guardado sai quando o encerramento termina sem repasse: baixa do saldo negativo ou estorno total', async () => {
    const negative = await juliana({ amounts: [] });
    await db.commissionAdjustment.create({
      data: { referrerId: negative.referrerId, amountCents: -2000, reason: 'manual' },
    });
    expect(await run(negative.referrerId)).toMatchObject({ writtenOff: 1 });
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: negative.referrerId } }))
        .closingEmailEncrypted,
    ).toBeNull();

    // Todas as comissões estornadas: o saldo zera; a rotina diária (sem indicador dado) limpa.
    const reversed = await juliana({ amounts: [3100] });
    await db.commission.updateMany({
      where: { referrerId: reversed.referrerId },
      data: { status: 'reversed', reversedAt: new Date() },
    });
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: reversed.referrerId } }))
        .closingEmailEncrypted,
    ).not.toBeNull();
    await worker.get(CreateClosingPayouts).execute({ now: new Date() });
    expect(
      (await db.referrer.findUniqueOrThrow({ where: { id: reversed.referrerId } }))
        .closingEmailEncrypted,
    ).toBeNull();
    expect(await payoutsOf(reversed.referrerId)).toHaveLength(0);
  });

  it('RN15 (M2) - o banco recusa repasse comum abaixo de R$ 50 e o de encerramento com valor zero; o de encerramento de R$ 31 passa', async () => {
    const person = await juliana({ amounts: [], close: true });
    const key = await db.referrerPixKey.findFirstOrThrow({
      where: { referrerId: person.referrerId },
    });
    const insert = (amountCents: number, isClosing: boolean) =>
      db.payout.create({
        data: {
          id: uuidV7(),
          referrerId: person.referrerId,
          amountCents,
          status: 'requested',
          pixKeyId: key.id,
          pixKeyMasked: key.keyMasked,
          externalRef: randomUUID(),
          idempotencyKey: randomUUID(),
          requestedAt: new Date(),
          isClosing,
        },
      });
    await expect(insert(3100, false)).rejects.toThrow(/chk_payouts_amount/);
    await expect(insert(0, true)).rejects.toThrow(/chk_payouts_amount/);
    await expect(insert(3100, true)).resolves.toMatchObject({ amountCents: 3100 });
  });

  it('RN09 (484(10)) - a comissão que libera depois da lápide não notifica a conta excluída; a de quem segue ativa notifica', async () => {
    const gone = await juliana({ amounts: [3100], release: false });
    const alive = await juliana({ amounts: [3100], release: false, close: false });
    const now = new Date(Date.now() + 40 * DAY);
    await worker.get(ReleaseCommissions).execute({ now });
    expect(
      await db.commission.count({ where: { referrerId: gone.referrerId, status: 'available' } }),
    ).toBe(1);
    expect(
      await db.notification.count({ where: { userId: gone.userId, type: 'commission' } }),
    ).toBe(0);
    expect(
      await db.notification.count({ where: { userId: alive.userId, type: 'commission' } }),
    ).toBe(1);
  });

  it('RN15 - se o saldo muda entre o cálculo e o repasse (closing_amount_changed), nada é criado e a rotina segue com os outros', async () => {
    const racing = await juliana({ amounts: [3100] });
    const calm = await juliana({ amounts: [3100] });
    const name = `inject_${randomUUID().replaceAll('-', '')}`;
    await owner.query(`
      CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO commission_adjustments (id, created_at, referrer_id, amount_cents, reason)
        VALUES (public.log_uuid_v7(), now(), NEW.referrer_id, 100, 'manual');
        RETURN NEW;
      END $$`);
    await owner.query(
      `CREATE TRIGGER ${name} BEFORE INSERT ON payouts FOR EACH ROW
       WHEN (NEW.is_closing AND NEW.referrer_id = '${racing.referrerId}') EXECUTE FUNCTION ${name}()`,
    );
    try {
      const tally = await worker.get(CreateClosingPayouts).execute({ now: new Date() });
      expect(tally.failed).toBeGreaterThanOrEqual(1);
    } finally {
      await owner.query(`DROP TRIGGER ${name} ON payouts`);
      await owner.query(`DROP FUNCTION ${name}()`);
    }
    expect(await payoutsOf(racing.referrerId)).toHaveLength(0);
    expect(await db.commissionAdjustment.count({ where: { referrerId: racing.referrerId } })).toBe(
      0,
    );
    // O outro indicador, na mesma rodada, foi criado.
    expect(await payoutsOf(calm.referrerId)).toHaveLength(1);
  });

  it('471(5) - a chave pendente que aparece nos 7 dias (sem passar pelo congelamento) cai na remoção do acesso, e a anterior segue valendo', async () => {
    const person = await juliana({ amounts: [3100], close: false });
    await ask(await openSession({ app, userId: person.userId }), person.email).expect(200);
    const late = await pendingKey({ referrerId: person.referrerId, status: 'pending_activation' });
    await owner.query(
      `UPDATE account_deletion_requests SET access_ends_on = $2::date
       WHERE user_id = $1 AND status = 'scheduled'`,
      [person.userId, dayToday()],
    );
    await worker.get(ExecuteAccountDeletions).execute({ now: new Date() });
    expect(await db.referrerPixKey.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({
      status: 'canceled',
    });
    expect(
      await db.referrerPixKey.count({ where: { referrerId: person.referrerId, status: 'active' } }),
    ).toBe(1);
  });
});
