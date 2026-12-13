import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import {
  SESSION_TOKENS,
  type SessionTokens,
} from '@/modules/access/application/ports/session-token.port';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { messageText, waitForInbox } from '../support/harness/mailpit';
import { randomCpf } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';
import { openSession, signedInUser } from '../support/harness/sessions';

const ORIGIN = 'http://localhost:5173';
const HOUR = 60 * 60_000;
const ip = () => `198.56.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const SUBJECT = 'Seus dados do Kore estão prontos';

/** Exportar os dados da conta (Conta RN20 e RN21; decisões 472, 475 e 484(3)). */
describe('Conta: exportar os dados (Conta RN20 e RN21; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  let owner: Client;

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
  const post = (url: string, cookie: string, body: object = {}) =>
    http()
      .post(url)
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip())
      .set('Cookie', cookie)
      .send(body);
  const ask = (cookie: string) => post('/v1/me/data-export', cookie);
  const download = (cookie: string, token: string) =>
    post('/v1/me/data-export/download', cookie, { token });
  /** O token do e-mail de ordem `nth` (1 = o primeiro) desta caixa, esperando ele chegar. */
  const tokenFor = async (email: string, nth = 1) => {
    let rows = await waitForInbox({ to: email, subject: SUBJECT });
    for (let tries = 0; rows.length < nth && tries < 50; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      rows = await waitForInbox({ to: email, subject: SUBJECT });
    }
    const latest = rows[0];
    const text = await messageText({ id: latest.ID });
    return /\/meus-dados#t=([\w-]+)/.exec(text)![1];
  };
  const openRequests = (userId: string) =>
    db.dataExportRequest.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });

  it('RN20 e RN21 - o pedido manda o link ao e-mail da conta e nada baixa na tela; o link abre com login e traz a conta e os vínculos, sem convidado', async () => {
    const ana = await signedInUser({ app, name: 'Ana Beatriz Moreira' });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    const party = await db.party.create({
      data: {
        weddingId,
        name: 'Família Moreira',
        linkToken: randomBytes(16).toString('base64url'),
      },
    });
    await db.guest.create({
      data: {
        weddingId,
        partyId: party.id,
        name: 'Convidado Sigiloso',
        email: 'sigilo@exemplo.com',
      },
    });

    // A marca do e-mail entra no arquivo (decisão 509(6)).
    const emailIssueAt = new Date();
    const lastEmailLoginAt = new Date(emailIssueAt.getTime() - HOUR);
    await db.user.update({
      where: { id: ana.userId },
      data: { emailIssue: 'bounce', emailIssueAt, lastEmailLoginAt },
    });

    const asked = await ask(ana.cookie).expect(202);
    expect(asked.body.emailMasked).toMatch(/\*/);
    expect(asked.body.emailMasked).not.toBe(ana.email);
    const expires = new Date(asked.body.expiresAt as string).getTime();
    expect(expires - Date.now()).toBeGreaterThan(23.9 * HOUR);
    expect(expires - Date.now()).toBeLessThanOrEqual(24 * HOUR);
    // O link não vai na resposta; só o hash fica no banco.
    expect(JSON.stringify(asked.body)).not.toMatch(/meus-dados/);
    const [stored] = await openRequests(ana.userId);
    expect(stored.tokenHash).not.toBe('');

    const token = await tokenFor(ana.email);
    expect(app.get<SessionTokens>(SESSION_TOKENS).hash({ token })).toBe(stored.tokenHash);
    const opened = await download(ana.cookie, token).expect(200);
    expect(opened.headers['content-disposition']).toContain('attachment');
    expect(opened.headers['cache-control']).toContain('no-store');
    expect(opened.body.account).toMatchObject({
      id: ana.userId,
      email: ana.email,
      name: 'Ana Beatriz Moreira',
      emailIssue: 'bounce',
      emailIssueAt: emailIssueAt.toISOString(),
      lastEmailLoginAt: lastEmailLoginAt.toISOString(),
    });
    expect(opened.body.weddings).toEqual([
      expect.objectContaining({
        weddingId,
        role: 'owner',
        leftAt: null,
        exports: [
          { kind: 'guests', path: `/v1/weddings/${weddingId}/guests/export` },
          { kind: 'declared_gifts', path: `/v1/weddings/${weddingId}/declared-gifts/export` },
          { kind: 'song_suggestions', path: `/v1/weddings/${weddingId}/song-suggestions/export` },
        ],
      }),
    ]);
    // Nada de convidado, de hash nem de token no arquivo.
    const text = JSON.stringify(opened.body);
    expect(text).not.toContain('Convidado Sigiloso');
    expect(text).not.toContain('sigilo@exemplo.com');
    expect(text).not.toContain(stored.tokenHash);
    expect(
      await db.applicationLog.count({
        where: {
          entityId: ana.userId,
          action: { in: ['user.data_export_requested', 'user.data_export_downloaded'] },
        },
      }),
    ).toBe(2);
    // Sem login o link não abre.
    await http()
      .post('/v1/me/data-export/download')
      .set('Origin', ORIGIN)
      .send({ token })
      .expect(401);
  });

  it('RN20 - o perfil de indicador sai com o documento mascarado, e a cerimonialista traz o contato e as cidades', async () => {
    const vera = await seedReferrer({ db, kind: 'planner', name: 'Vera Indicadora' });
    const cpf = randomCpf();
    await db.referrer.update({
      where: { userId: vera.userId },
      data: {
        taxIdType: 'cpf',
        taxIdEncrypted: await app
          .get<FieldCipher>(FIELD_CIPHER)
          .encrypt({ plaintext: cpf, context: { table: 'referrers', column: 'tax_id_encrypted' } }),
      },
    });
    const user = await db.user.findUniqueOrThrow({ where: { id: vera.userId } });
    const cookie = await openSession({ app, userId: vera.userId });
    await ask(cookie).expect(202);
    const opened = await download(cookie, await tokenFor(user.email as string)).expect(200);
    expect(opened.body.referrer).toMatchObject({
      kind: 'planner',
      referralCode: vera.referralCode,
      taxIdType: 'cpf',
      taxIdMasked: `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**`,
      planner: { creditName: 'Vera Indicadora' },
    });
    expect(JSON.stringify(opened.body)).not.toContain(cpf);
  });

  it('RN21 - o link de outra conta e o que não existe dão 404 DATA_EXPORT_NOT_FOUND', async () => {
    const ana = await signedInUser({ app });
    const bia = await signedInUser({ app });
    await ask(ana.cookie).expect(202);
    const token = await tokenFor(ana.email);
    expect((await download(bia.cookie, token).expect(404)).body.error).toBe(
      'DATA_EXPORT_NOT_FOUND',
    );
    expect((await download(ana.cookie, 'nao-existe').expect(404)).body.error).toBe(
      'DATA_EXPORT_NOT_FOUND',
    );
    await download(ana.cookie, token).expect(200);
  });

  it('RN21 - o link vale 24 horas: passadas 25, 410 DATA_EXPORT_EXPIRED; um pedido novo troca o link anterior', async () => {
    const ana = await signedInUser({ app });
    await ask(ana.cookie).expect(202);
    const first = await tokenFor(ana.email);
    await owner.query(
      `UPDATE data_export_requests SET created_at = created_at - interval '25 hours',
         expires_at = expires_at - interval '25 hours' WHERE user_id = $1`,
      [ana.userId],
    );
    expect((await download(ana.cookie, first).expect(410)).body.error).toBe('DATA_EXPORT_EXPIRED');

    await ask(ana.cookie).expect(202);
    const second = await tokenFor(ana.email, 2);
    await download(ana.cookie, second).expect(200);
    await ask(ana.cookie).expect(202);
    // O terceiro pedido trocou o segundo.
    expect((await download(ana.cookie, second).expect(410)).body.error).toBe('DATA_EXPORT_EXPIRED');
  });

  it('RN21 - pede login recente: sessão velha recebe 403 REAUTH_REQUIRED e nada é criado', async () => {
    const ana = await signedInUser({ app });
    await db.session.updateMany({
      where: { userId: ana.userId },
      data: { authenticatedAt: new Date(Date.now() - HOUR) },
    });
    expect((await ask(ana.cookie).expect(403)).body.error).toBe('REAUTH_REQUIRED');
    expect(await openRequests(ana.userId)).toHaveLength(0);
  });

  it('RN21 - são 3 pedidos por dia; o quarto recebe 429 com a hora em que volta', async () => {
    const ana = await signedInUser({ app });
    for (let index = 0; index < 3; index++) await ask(ana.cookie).expect(202);
    const refused = await ask(ana.cookie).expect(429);
    expect(refused.body).toMatchObject({
      error: 'TOO_MANY_DATA_EXPORTS',
      availableAt: expect.any(String) as string,
    });
    expect(new Date(refused.body.availableAt as string).getTime()).toBeGreaterThan(Date.now());
    expect(await openRequests(ana.userId)).toHaveLength(3);
  });

  it('RN21 (484(3)) - enquanto o Cancelar de uma troca de e-mail valer, 409 RECENT_ACCESS_CHANGE com a data; vencido, o pedido passa', async () => {
    const ana = await signedInUser({ app });
    const until = new Date(Date.now() + 2 * 24 * HOUR);
    await owner.query(
      `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
         changed_at, cancel_expires_at) VALUES ($1, $2, $3, $4, $5, now(), $6)`,
      [
        randomUUID(),
        ana.userId,
        `antigo.${randomUUID()}@kore.local`,
        ana.email,
        randomUUID(),
        until,
      ],
    );
    const refused = await ask(ana.cookie).expect(409);
    expect(refused.body.error).toBe('RECENT_ACCESS_CHANGE');
    expect(new Date(refused.body.availableAt as string).getTime()).toBe(until.getTime());
    expect(await openRequests(ana.userId)).toHaveLength(0);
    await owner.query(
      `UPDATE email_changes SET cancel_expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [ana.userId],
    );
    await ask(ana.cookie).expect(202);
  });

  it('RN21 (RN09) - nos 7 dias da exclusão o pedido é congelado (409 ACCOUNT_DELETION_SCHEDULED) e nada é criado', async () => {
    const ana = await signedInUser({ app });
    await post('/v1/me/deletion', ana.cookie, { email: ana.email }).expect(200);
    const refused = await ask(ana.cookie).expect(409);
    expect(refused.body.error).toBe('ACCOUNT_DELETION_SCHEDULED');
    expect(await openRequests(ana.userId)).toHaveLength(0);
  });

  it('RN21 (D4) - o Cancelar da troca de e-mail derruba o link de exportação que ainda estava aberto', async () => {
    const ana = await signedInUser({ app });
    await ask(ana.cookie).expect(202);
    const token = await tokenFor(ana.email);
    const cancelToken = randomUUID();
    await owner.query(
      `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
         changed_at, cancel_expires_at)
       VALUES ($1, $2, $3, $4, $5, now(), now() + interval '3 days')`,
      [
        randomUUID(),
        ana.userId,
        `antigo.${randomUUID()}@kore.local`,
        ana.email,
        app.get<SessionTokens>(SESSION_TOKENS).hash({ token: cancelToken }),
      ],
    );
    await http()
      .post('/v1/email-change-cancellations')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip())
      .send({ token: cancelToken })
      .expect(200);
    const [row] = await openRequests(ana.userId);
    expect(row.invalidatedAt).not.toBeNull();
    // A conta voltou ao e-mail antigo e as sessões caíram; o link também já não vale.
    const again = await signedInUser({ app });
    expect((await download(again.cookie, token).expect(404)).body.error).toBe(
      'DATA_EXPORT_NOT_FOUND',
    );
  });

  it('RN21 (RN09) - a função recusa com a exclusão aberta mesmo sem o decorator: devolve scheduled com o fim do acesso', async () => {
    const ana = await signedInUser({ app });
    await post('/v1/me/deletion', ana.cookie, { email: ana.email }).expect(200);
    const { rows } = await owner.query<{ result: string; available_at: Date }>(
      `SELECT result, available_at FROM request_data_export($1, $2, $3, now() + interval '24 hours', now())`,
      [randomUUID(), ana.userId, randomUUID()],
    );
    expect(rows[0].result).toBe('scheduled');
    expect(rows[0].available_at.getTime()).toBeGreaterThan(Date.now());
    expect(await openRequests(ana.userId)).toHaveLength(0);
  });

  it('RN20 - o casamento de que a pessoa saiu aparece com a data de saída e sem os caminhos de exportação', async () => {
    const ana = await signedInUser({ app });
    const marcos = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: marcos.userId });
    await db.membership.create({ data: { weddingId, userId: ana.userId, role: 'collaborator' } });
    await db.membership.updateMany({
      where: { weddingId, userId: ana.userId },
      data: { removedAt: new Date() },
    });
    await ask(ana.cookie).expect(202);
    const opened = await download(ana.cookie, await tokenFor(ana.email)).expect(200);
    expect(opened.body.weddings).toEqual([
      expect.objectContaining({
        weddingId,
        role: 'collaborator',
        leftAt: expect.any(String) as string,
        exports: [],
      }),
    ]);
  });

  it('RN21 - o endereço meus-dados é reservado e não vira site de casamento', async () => {
    const ana = await signedInUser({ app });
    const answer = await http()
      .get('/v1/weddings/slug-availability')
      .query({ slug: 'meus-dados' })
      .set('Cookie', ana.cookie)
      .expect(200);
    expect(answer.body).toMatchObject({ available: false, reason: 'reserved' });
  });

  it('RN21 - o app só lê o pedido sem o hash, e só o dele; as funções ficam com quem deve', async () => {
    const ana = await signedInUser({ app });
    await ask(ana.cookie).expect(202);
    const privilege = async (role: string, signature: string) =>
      (
        await owner.query<{ allowed: boolean }>(
          `SELECT has_function_privilege($1, $2, 'EXECUTE') AS allowed`,
          [role, signature],
        )
      ).rows[0].allowed;
    const column = async (role: string, name: string) =>
      (
        await owner.query<{ allowed: boolean }>(
          `SELECT has_column_privilege($1, 'data_export_requests', $2, 'SELECT') AS allowed`,
          [role, name],
        )
      ).rows[0].allowed;
    expect(await column('kore_app', 'token_hash')).toBe(false);
    expect(await column('kore_app', 'expires_at')).toBe(true);
    const requestSignature = 'request_data_export(uuid, uuid, text, timestamptz, timestamptz)';
    expect(await privilege('kore_app', requestSignature)).toBe(false);
    expect(await privilege('kore_backoffice', requestSignature)).toBe(true);
    expect(await privilege('kore_app', 'data_export_open(text, timestamptz)')).toBe(true);
    const forced = await owner.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'data_export_requests'`,
    );
    expect(forced.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });
});
