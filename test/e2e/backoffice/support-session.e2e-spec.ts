import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import request from 'supertest';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { PrismaService } from '@/shared/database/prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { publishByPayment } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedReferrerWedding, seedWedding } from '../support/factories/weddings';
import { markAccountDeleted } from '../support/factories/deleted-accounts';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
const MINUTE_MS = 60_000;
const day = (value: string) => new Date(`${value}T00:00:00Z`);

/**
 * Ver como o casal (Backoffice - acesso RN08; B9-1 e B9-5): só leitura pelo
 * guard e pelo banco (kore_support), o fim sozinho e o log por requisição.
 */
describe('Backoffice: Ver como o casal (Backoffice - acesso RN08; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
  const eventDate = addMonths({ day: today, months: 2 });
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
  const start = (cookie: string, weddingId: string) =>
    http()
      .post(`/v1/admin/weddings/${weddingId}/support-sessions`)
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .send({ reason: 'Casal não acha os convidados.' });

  /** "Ana & Marcos" publicado, com um grupo. */
  async function couple() {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({ where: { id: weddingId }, data: { eventDate: day(eventDate) } });
    await publishByPayment({ app, cookie: ana.cookie, weddingId, endDate });
    await http()
      .post(`/v1/weddings/${weddingId}/parties`)
      .set('Cookie', ana.cookie)
      .set('Origin', ORIGIN)
      .send({ name: 'Família Moreira', guests: [{ name: 'Célia Moreira', ageGroup: 'adult' }] })
      .expect(201);
    return { ana, weddingId };
  }

  async function viewing() {
    const support = await staffUser({ app, role: 'support', name: 'Bruno Tavares' });
    const { ana, weddingId } = await couple();
    const started = await start(support.cookie, weddingId).expect(201);
    return { support, ana, weddingId, supportSessionId: started.body.supportSessionId as string };
  }

  it('RN08 e decisão 412(1) - o suporte não lê o link do grupo: o banco nega a coluna, o grupo vem sem o link e a fila de envio fica fechada', async () => {
    const { support, ana, weddingId } = await viewing();
    const [{ link, name }] = await db.$queryRaw<{ link: boolean; name: boolean }[]>`
      SELECT has_column_privilege('kore_support', 'parties', 'link_token', 'SELECT') AS link,
             has_column_privilege('kore_support', 'parties', 'name', 'SELECT') AS name`;
    expect({ link, name }).toEqual({ link: false, name: true });
    // E a leitura de verdade no papel: o banco recusa.
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE kore_support`;
        return tx.$queryRaw`SELECT link_token FROM parties LIMIT 1`;
      }),
    ).rejects.toThrow(/permission denied/);

    const list = await http()
      .get(`/v1/weddings/${weddingId}/parties`)
      .set('Cookie', ana.cookie)
      .expect(200);
    const partyId = (list.body.data as { id: string }[])[0].id;
    const own = await http()
      .get(`/v1/weddings/${weddingId}/parties/${partyId}`)
      .set('Cookie', ana.cookie)
      .expect(200);
    expect(own.body.link.url).toEqual(expect.stringContaining('/'));

    const viewed = await http()
      .get(`/v1/weddings/${weddingId}/parties/${partyId}`)
      .set('Cookie', support.cookie)
      .expect(200);
    expect(viewed.body).toMatchObject({ name: 'Família Moreira', link: { url: null } });
    expect(JSON.stringify(viewed.body)).not.toContain(own.body.link.url as string);
    const { linkToken } = await db.party.findUniqueOrThrow({ where: { id: partyId } });
    expect(JSON.stringify(viewed.body)).not.toContain(linkToken);

    const queue = await http()
      .get(`/v1/weddings/${weddingId}/deliveries/queue`)
      .query({ kind: 'invite', partyIds: partyId })
      .set('Cookie', support.cookie)
      .expect(403);
    expect(queue.body.error).toBe('SUPPORT_READ_ONLY');
  });

  it('Conta RN11 - no Ver como o casal, a última resposta de quem teve a conta excluída vem com a marca', async () => {
    const { support, ana, weddingId } = await viewing();
    await db.party.updateMany({
      where: { weddingId },
      data: {
        deliveryStatus: 'responded',
        respondedAt: new Date(),
        lastResponseActor: 'couple',
        lastResponseUserId: ana.userId,
      },
    });
    await markAccountDeleted({ db, userId: ana.userId });

    const response = await http()
      .get(`/v1/weddings/${weddingId}/parties`)
      .set('Cookie', support.cookie)
      .expect(200);

    expect(response.body.data[0].lastResponse).toMatchObject({
      actorName: null,
      actorNameAccountDeleted: true,
    });
  });

  it('Conta RN11 - a função das contas excluídas só responde pelo casamento da sessão', async () => {
    const { ana, weddingId } = await viewing();
    const other = await couple();
    await markAccountDeleted({ db, userId: ana.userId });
    await markAccountDeleted({ db, userId: other.ana.userId });
    const prisma = app.get(PrismaService);

    for (const role of ['kore_app', 'kore_support']) {
      const rows = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.wedding_id', ${weddingId}, true)`;
        await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
        return tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM wedding_deleted_accounts() AS id`;
      });
      expect(rows).toEqual([{ id: ana.userId }]);
    }
  });

  it('RN08 - começa com o motivo; o /me traz a faixa; as telas do casal leem como a colaboradora', async () => {
    const { support, weddingId, supportSessionId } = await viewing();
    const me = await http().get('/v1/me').set('Cookie', support.cookie).expect(200);
    expect(me.body.supportSession).toEqual({
      // O Sair encerra a sessão por este id (decisão 403(11)).
      supportSessionId,
      weddingId,
      coupleNames: 'Ana & Marcos',
      partnerNames: ['Ana', 'Marcos'],
      lifecycle: {
        status: 'published',
        blocked: false,
        endDate,
        graceUntil: null,
        expiredAt: null,
        paidThrough: endDate,
        deletionScheduledFor: null,
        deletionSource: null,
        deletionHold: null,
      },
      startedAt: expect.any(String),
      expiresAt: expect.any(String),
    });
    const parties = await http()
      .get(`/v1/weddings/${weddingId}/parties`)
      .set('Cookie', support.cookie)
      .expect(200);
    expect(JSON.stringify(parties.body)).toContain('Família Moreira');

    // Decisão 316(12): o casal bloqueado durante a sessão aparece no lifecycle da faixa.
    await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
    const blocked = await http().get('/v1/me').set('Cookie', support.cookie).expect(200);
    expect(blocked.body.supportSession.lifecycle).toMatchObject({ blocked: true });
    await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: null } });
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'support_session.started', supportSessionId },
    });
    const lines = await db.applicationLog.findMany({
      where: { action: 'support_session.request', supportSessionId },
    });
    expect(lines.map((line) => line.data)).toContainEqual({
      method: 'GET',
      route: '/v1/weddings/:weddingId/parties',
    });
  });

  it('RN08 - toda leitura do casamento passa (sem 500 e sem 404), e toda escrita é 403 SUPPORT_READ_ONLY', async () => {
    const { support, weddingId } = await viewing();
    const document = JSON.parse(readFileSync(resolve('openapi.json'), 'utf8')) as {
      paths: Record<string, Record<string, unknown>>;
    };
    // O GET que devolve arquivo (o 200 com um corpo binário) leva os dados para fora.
    const returnsFile = (operation: unknown) =>
      JSON.stringify(
        (operation as { responses?: Record<string, unknown> }).responses?.['200'] ?? {},
      ).includes('"binary"');
    const routes = Object.entries(document.paths).flatMap(([path, item]) =>
      (['get', 'post', 'put', 'patch', 'delete'] as const)
        .filter((method) => path.includes('{weddingId}') && item[method])
        .map((method) => ({ method, path })),
    );
    // O único POST que só lê: o QR do Check-in (Check-in RN12).
    const readsByPost = 'post /v1/weddings/{weddingId}/check-in/lookup';
    const broken: string[] = [];
    for (const { method, path } of routes) {
      if (`${method} ${path}` === readsByPost) continue;
      const url = path.replace('{weddingId}', weddingId).replace(/\{[^}]+\}/g, () => randomUUID());
      const response = await http()
        [method](url)
        .set('Cookie', support.cookie)
        .set('Origin', ORIGIN);
      const error = response.body?.error as string | undefined;
      if (method !== 'get' || returnsFile(document.paths[path][method])) {
        if (response.status !== 403 || error !== 'SUPPORT_READ_ONLY')
          broken.push(`${method} ${path} → ${response.status} ${error ?? ''}`);
      } else if (response.status >= 500 || error === 'WEDDING_NOT_FOUND') {
        broken.push(`${method} ${path} → ${response.status} ${error ?? ''}`);
      }
    }
    expect(broken).toEqual([]);
    expect(
      routes.filter(
        ({ method, path }) => method === 'get' && returnsFile(document.paths[path][method]),
      ).length,
    ).toBeGreaterThanOrEqual(2);
    // O Exportar leva os dados para fora.
    const exported = await http()
      .get(`/v1/weddings/${weddingId}/guests/export`)
      .query({ format: 'xlsx', who: 'all', columns: 'party,name' })
      .set('Cookie', support.cookie)
      .expect(403);
    expect(exported.body.error).toBe('SUPPORT_READ_ONLY');
  });

  it('Conta RN21 - no Ver como o casal, pedir e baixar a exportação dos dados é 403, e nada é criado', async () => {
    const { support } = await viewing();
    for (const [path, body] of [
      ['/v1/me/data-export', {}],
      ['/v1/me/data-export/download', { token: 'x'.repeat(43) }],
    ] as const) {
      const response = await http()
        .post(path)
        .set('Cookie', support.cookie)
        .set('Origin', ORIGIN)
        .send(body)
        .expect(403);
      expect((response.body as { error: string }).error).toBe('ACTION_NOT_ALLOWED');
    }
    expect(await db.dataExportRequest.count({ where: { userId: support.userId } })).toBe(0);
  });

  it('RN08 - outro casamento é 403 ACTION_NOT_ALLOWED; a central do dono também fica fora', async () => {
    const { support } = await viewing();
    const other = await couple();
    expect(
      (
        await http()
          .get(`/v1/weddings/${other.weddingId}/parties`)
          .set('Cookie', support.cookie)
          .expect(403)
      ).body.error,
    ).toBe('ACTION_NOT_ALLOWED');
    expect(
      (
        await http()
          .get('/v1/me/notifications')
          .query({ weddingId: other.weddingId })
          .set('Cookie', support.cookie)
          .expect(403)
      ).body.error,
    ).toBe('ACTION_NOT_ALLOWED');
  });

  it('RN08 (B9-1) - o banco garante: o kore_support não grava e não lê outro casamento', async () => {
    const { weddingId } = await viewing();
    const other = await couple();
    const prisma = app.get(PrismaService);
    const asSupport = <T>(
      work: (tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0]) => Promise<T>,
    ) =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.wedding_id', ${weddingId}, true)`;
        await tx.$executeRaw`SET LOCAL ROLE kore_support`;
        return work(tx);
      });
    const party = await db.party.findFirstOrThrow({ where: { weddingId } });
    await expect(
      asSupport(
        (tx) =>
          tx.$executeRaw`INSERT INTO guests (id, wedding_id, party_id, name, updated_at)
          VALUES (${randomUUID()}::uuid, ${weddingId}::uuid, ${party.id}::uuid, 'Intruso', now())`,
      ),
    ).rejects.toThrow(/permission denied/);
    const mine = await asSupport((tx) => tx.guest.count({ where: { weddingId } }));
    const theirs = await asSupport((tx) =>
      tx.guest.count({ where: { weddingId: other.weddingId } }),
    );
    expect([mine > 0, theirs]).toEqual([true, 0]);
  });

  it('RN08 e RN02 (decisão 272(2)) - pela API, a Cobrança no Ver como o casal vem como a da colaboradora: só o status e as datas', async () => {
    const { support, ana, weddingId } = await viewing();
    const asOwner = await http()
      .get(`/v1/weddings/${weddingId}/billing`)
      .set('Cookie', ana.cookie)
      .expect(200);
    expect(asOwner.body.payments).toEqual(expect.any(Array));

    const asSupport = await http()
      .get(`/v1/weddings/${weddingId}/billing`)
      .set('Cookie', support.cookie)
      .expect(200);
    expect(Object.keys(asSupport.body as object).sort()).toEqual(
      [
        'awaitingPayment',
        'endDate',
        'expiredAt',
        'graceUntil',
        'paidThrough',
        'publicationSource',
        'publishedAt',
        'purgeAt',
        'status',
      ].sort(),
    );
    expect(asSupport.body.status).toBe(asOwner.body.status);
    const body = JSON.stringify(asSupport.body);
    for (const hidden of ['Cents', 'method', 'installments', 'payerTaxIdLast4', 'pixCopyPaste'])
      expect(body).not.toContain(hidden);
  });

  it('RN08 e Casos de borda - o Ver como o casal abre no casamento bloqueado e no expirado (retenção); bloquear com a sessão aberta mantém a leitura', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support', name: 'Bruno Tavares' });
    const read = (cookie: string, weddingId: string) =>
      http().get(`/v1/weddings/${weddingId}/parties`).set('Cookie', cookie);

    const blocked = await couple();
    await db.wedding.update({
      where: { id: blocked.weddingId },
      data: { blockedAt: new Date() },
    });
    await start(support.cookie, blocked.weddingId).expect(201);
    expect(
      JSON.stringify((await read(support.cookie, blocked.weddingId).expect(200)).body),
    ).toContain('Família Moreira');

    const expired = await couple();
    await db.wedding.update({ where: { id: expired.weddingId }, data: { status: 'expired' } });
    await start(admin.cookie, expired.weddingId).expect(201);
    await read(admin.cookie, expired.weddingId).expect(200);

    // O Admin bloqueia o casamento que o suporte está vendo: a sessão segue, só de leitura.
    const open = await viewing();
    await http()
      .post(`/v1/admin/weddings/${open.weddingId}/block`)
      .set('Cookie', admin.cookie)
      .set('Origin', ORIGIN)
      .send({ reason: 'Conteúdo denunciado.' })
      .expect(200);
    await read(open.support.cookie, open.weddingId).expect(200);
    const write = await http()
      .post(`/v1/weddings/${open.weddingId}/parties`)
      .set('Cookie', open.support.cookie)
      .set('Origin', ORIGIN)
      .send({ name: 'Intrusos', guests: [{ name: 'X', ageGroup: 'adult' }] })
      .expect(403);
    expect(write.body.error).toBe('SUPPORT_READ_ONLY');
    expect(
      await db.supportSession.findUniqueOrThrow({ where: { id: open.supportSessionId } }),
    ).toMatchObject({ endedAt: null });
  });

  it('RN08 (decisão 275) - a wedding_partner_names, no papel do suporte, só devolve os nomes do casamento da sessão', async () => {
    const { weddingId } = await viewing();
    const other = await couple();
    const prisma = app.get(PrismaService);
    const namesAs = async (wedding: string) =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.wedding_id', ${weddingId}, true)`;
        await tx.$executeRaw`SET LOCAL ROLE kore_support`;
        const [row] = await tx.$queryRaw<{ names: string[] }[]>`
          SELECT wedding_partner_names(${wedding}::uuid) AS names`;
        return row.names;
      });
    expect((await namesAs(weddingId)).length).toBeGreaterThan(0);
    expect(await namesAs(other.weddingId)).toEqual([]);
    // Fora do papel do suporte a função segue igual: os e2e da notificação
    // wedding_published (planner-notifications) conferem o partnerNames.
  });

  it('RN02 e RN08 (decisão 69) - o banco garante também as colunas: do pagamento só o ciclo, de quem tem acesso só nome, e-mail e foto e só deste casamento; do indicador só o tipo, e só os membros ativos', async () => {
    const { weddingId } = await viewing();
    const prisma = app.get(PrismaService);
    const asSupport = <T>(
      work: (tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0]) => Promise<T>,
    ) =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.wedding_id', ${weddingId}, true)`;
        await tx.$executeRaw`SET LOCAL ROLE kore_support`;
        return work(tx);
      });

    await asSupport((tx) => tx.$queryRaw`SELECT id, status, kind, paid_at FROM payments`);
    for (const column of [
      'method',
      'installments',
      'amount_cents',
      'payer_tax_id_last4',
      'payer_name',
      'gateway_payment_id',
      'refund_reason',
    ])
      await expect(
        asSupport((tx) => tx.$queryRawUnsafe(`SELECT ${column} FROM payments`)),
      ).rejects.toThrow(/permission denied/);
    await asSupport((tx) => tx.$queryRaw`SELECT id, name, email, avatar_key FROM users LIMIT 1`);
    // Decisão 272(1): só quem tem vínculo com o casamento da sessão, não outro casal.
    const other = await couple();
    const owners = await db.membership.findMany({
      where: { weddingId: { in: [weddingId, other.weddingId] }, role: 'owner' },
      select: { weddingId: true, userId: true },
    });
    const readable = await asSupport((tx) =>
      tx.user.findMany({
        where: { id: { in: owners.map((owner) => owner.userId) } },
        select: { id: true },
      }),
    );
    expect(readable.map((user) => user.id).sort()).toEqual(
      owners
        .filter((owner) => owner.weddingId === weddingId)
        .map((owner) => owner.userId)
        .sort(),
    );
    expect(await asSupport((tx) => tx.user.count())).toBeLessThan(await db.user.count());
    for (const column of ['platform_role', 'status', 'access_email_changed_at'])
      await expect(
        asSupport((tx) => tx.$queryRawUnsafe(`SELECT ${column} FROM users LIMIT 1`)),
      ).rejects.toThrow(/permission denied/);

    const planner = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const membership = await db.membership.create({
      data: { weddingId, userId: planner.userId, role: 'collaborator' },
    });
    const visible = () =>
      asSupport((tx) => tx.referrer.count({ where: { userId: planner.userId } }));
    expect(await visible()).toBe(1);
    await db.membership.update({ where: { id: membership.id }, data: { removedAt: new Date() } });
    expect(await visible()).toBe(0);
    // Antes, a referrers_public_select (USING true) somava: o suporte lia todo indicador, com o CPF cifrado.
    const outsider = await seedReferrer({ db, kind: 'planner', name: 'Fabiana Soares' });
    expect(await asSupport((tx) => tx.referrer.count({ where: { userId: outsider.userId } }))).toBe(
      0,
    );
    for (const column of ['tax_id_encrypted', 'tax_id_hash', 'rate_percent'])
      await expect(
        asSupport((tx) => tx.$queryRawUnsafe(`SELECT ${column} FROM referrers LIMIT 1`)),
      ).rejects.toThrow(/permission denied/);
  });

  it('RN08 - termina sozinha com 30 minutos sem requisição e no teto de 2 horas', async () => {
    const idle = await viewing();
    await db.supportSession.update({
      where: { id: idle.supportSessionId },
      data: { lastSeenAt: new Date(Date.now() - 31 * MINUTE_MS) },
    });
    const ended = await http()
      .get(`/v1/weddings/${idle.weddingId}/parties`)
      .set('Cookie', idle.support.cookie)
      .expect(403);
    expect(ended.body).toMatchObject({ error: 'SUPPORT_SESSION_ENDED', reason: 'idle' });
    expect(
      await db.supportSession.findUniqueOrThrow({ where: { id: idle.supportSessionId } }),
    ).toMatchObject({
      endReason: 'idle',
      endedAt: expect.any(Date),
    });
    expect(
      (await http().get('/v1/me').set('Cookie', idle.support.cookie).expect(200)).body
        .supportSession,
    ).toBeNull();

    const long = await viewing();
    await db.supportSession.update({
      where: { id: long.supportSessionId },
      data: { startedAt: new Date(Date.now() - 121 * MINUTE_MS) },
    });
    const capped = await http()
      .get(`/v1/weddings/${long.weddingId}/parties`)
      .set('Cookie', long.support.cookie)
      .expect(403);
    expect(capped.body).toMatchObject({ error: 'SUPPORT_SESSION_ENDED', reason: 'max_duration' });
  });

  it('RN08 - Sair encerra; o logout do staff também; sem dono, 409 NO_OWNER', async () => {
    const { support, supportSessionId } = await viewing();
    await http()
      .post(`/v1/admin/support-sessions/${supportSessionId}/end`)
      .set('Cookie', support.cookie)
      .set('Origin', ORIGIN)
      .expect(200);
    expect(
      await db.supportSession.findUniqueOrThrow({ where: { id: supportSessionId } }),
    ).toMatchObject({
      endReason: 'exit',
    });
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'support_session.ended', supportSessionId },
    });
    await http()
      .post(`/v1/admin/support-sessions/${supportSessionId}/end`)
      .set('Cookie', support.cookie)
      .set('Origin', ORIGIN)
      .expect(404);

    const second = await viewing();
    await http()
      .post('/v1/auth/logout')
      .set('Cookie', second.support.cookie)
      .set('Origin', ORIGIN)
      .expect(204);
    expect(
      await db.supportSession.findUniqueOrThrow({ where: { id: second.supportSessionId } }),
    ).toMatchObject({
      endReason: 'logout',
    });

    const juliana = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const { weddingId: ownerless } = await seedReferrerWedding({
      db,
      referrerUserId: juliana.userId,
      status: 'awaiting_couple',
    });
    const fresh = await staffUser({ app, role: 'support' });
    expect((await start(fresh.cookie, ownerless).expect(409)).body.error).toBe('NO_OWNER');
  });

  it('RN01 e RN08 - o papel do staff é relido a cada requisição: sem papel, a sessão de suporte acaba com 403 STAFF_ONLY e o motivo role_revoked', async () => {
    const { support, weddingId, supportSessionId } = await viewing();
    await db.user.update({ where: { id: support.userId }, data: { platformRole: 'none' } });
    const refused = await http()
      .get(`/v1/weddings/${weddingId}/parties`)
      .set('Cookie', support.cookie)
      .expect(403);
    expect(refused.body.error).toBe('STAFF_ONLY');
    expect(
      (await db.supportSession.findUniqueOrThrow({ where: { id: supportSessionId } })).endedAt,
    ).toEqual(expect.any(Date));
    // Motivo próprio na auditoria, não o do Sair.
    expect(
      (await db.supportSession.findUniqueOrThrow({ where: { id: supportSessionId } })).endReason,
    ).toBe('role_revoked');
    // A sessão de suporte acabou: o casamento não é dela (sem vínculo, 404).
    await http().get(`/v1/weddings/${weddingId}/parties`).set('Cookie', support.cookie).expect(404);
  });
});
