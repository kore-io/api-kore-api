import { INestApplication } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { purgeWeddingData } from '@/modules/access/infrastructure/backoffice/wedding-purge';
import { addMonths } from '@/modules/billing/domain/payments/pricing';
import {
  ADMIN_INSIGHTS_READER,
  type AdminInsightsReader,
} from '@/modules/backoffice/application/ports/admin-insights.reader.port';
import { localDate } from '@/shared/kernel/time/local-date';
import { PrismaAdminInsightsReader } from '@/modules/backoffice/infrastructure/backoffice/prisma-admin-insights.reader';
import { createTestApp } from '../support/harness/create-test-app';
import { devPaymentEvent, expectStatus, payForPublication } from '../support/factories/payments';
import { seedReferrer } from '../support/factories/referrers';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { writeBetweenReads } from '../support/harness/write-between-reads';
import { seedWedding } from '../support/factories/weddings';
import { markAccountDeleted } from '../support/factories/deleted-accounts';
import { textWithoutIds } from '../support/harness/text-without-ids';

const ORIGIN = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? 'http://localhost:5173';
const DAY_MS = 86_400_000;

/**
 * Backoffice: Visão geral, busca, log e alertas (Backoffice - acesso RN02,
 * RN03, RN04, RN11 e RN12). O kore_test é compartilhado: cada caso procura as
 * próprias linhas.
 */
describe('Backoffice: visão geral, busca, log e alertas (Backoffice - acesso RN02 a RN04, RN11 e RN12; banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const get = (cookie: string, path: string, query: Record<string, string> = {}) =>
    http().get(`/v1/admin${path}`).query(query).set('Cookie', cookie);
  const post = (cookie: string, path: string) =>
    http().post(`/v1/admin${path}`).set('Cookie', cookie).set('Origin', ORIGIN).send({});

  it('RN04 e RN02 - a Visão geral: o Admin recebe a receita, os repasses pedidos e o gráfico da receita; o suporte não recebe esses campos', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support' });

    const asAdmin = await get(admin.cookie, '/overview').expect(200);
    expect(asAdmin.body).toMatchObject({
      month: expect.stringMatching(/^\d{4}-\d{2}$/),
      weddingsCreated: expect.any(Number),
      weddingsPublished: expect.any(Number),
      plannersActive: expect.any(Number),
      plannersNew: expect.any(Number),
      openAlerts: expect.any(Number),
      revenue: { publicationsCents: expect.any(Number), extensionsCents: expect.any(Number) },
      payoutsRequested: { count: expect.any(Number), amountCents: expect.any(Number) },
    });
    for (const chart of ['created', 'published', 'activated', 'revenueCents'])
      expect(asAdmin.body.charts[chart]).toHaveLength(12);
    const created = asAdmin.body.charts.created as { month: string }[];
    expect(created[created.length - 1].month).toBe(asAdmin.body.month);

    const asSupport = await get(support.cookie, '/overview').expect(200);
    expect(asSupport.body).not.toHaveProperty('revenue');
    expect(asSupport.body).not.toHaveProperty('payoutsRequested');
    expect(asSupport.body.charts).not.toHaveProperty('revenueCents');
    expect(asSupport.body.charts.created).toHaveLength(12);
    expect(asSupport.body.charts.activated).toHaveLength(12);
  });

  it('RN03 - a busca acha o casamento pelo slug, pelo nome e pelo e-mail, e o indicador pelo código; o termo vai ao log só em hash', async () => {
    const support = await staffUser({ app, role: 'support' });
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    const token = randomUUID().slice(0, 8);
    await db.wedding.update({ where: { id: weddingId }, data: { slug: `moreira-${token}` } });
    await db.partner.updateMany({
      where: { weddingId, slot: 2 },
      data: { displayName: `Marcos Moreira${token}` },
    });
    const juliana = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });

    const found = async (q: string) =>
      (await get(support.cookie, '/search', { q }).expect(200)).body as {
        weddings: { id: string }[];
        referrers: { referralCode: string; kind: string; name: string }[];
      };
    expect((await found(`moreira-${token}`)).weddings.map((row) => row.id)).toEqual([weddingId]);
    expect((await found(`Moreira${token.toUpperCase()}`)).weddings.map((row) => row.id)).toEqual([
      weddingId,
    ]);
    expect((await found(ana.email)).weddings.map((row) => row.id)).toEqual([weddingId]);
    expect((await found(juliana.referralCode)).referrers).toEqual([
      expect.objectContaining({
        referralCode: juliana.referralCode,
        kind: 'planner',
        name: 'Juliana Prado',
        // Decisão 415(1): o e-mail, para separar homônimos.
        email: `${juliana.referralCode}@kore.local`,
      }),
    ]);

    const logs = await db.applicationLog.findMany({
      where: { action: 'admin.search', actorUserId: support.userId },
    });
    expect(logs).toHaveLength(4);
    for (const log of logs) {
      // A leitura do staff vai ao log com o IP em hash.
      expect(log.ipHash).toEqual(expect.any(String));
      expect(log.data).toMatchObject({ termHash: expect.any(String) });
      expect(JSON.stringify(log.data)).not.toContain(token);
      expect(JSON.stringify(log.data)).not.toContain(ana.email);
    }
    await get(support.cookie, '/search', { q: 'a' }).expect(400);
    // O byte nulo, que o Postgres recusaria num texto, para na validação.
    const control = await get(support.cookie, '/search', {
      q: `ab${String.fromCharCode(0)}cd`,
    }).expect(400);
    expect(control.body.errors).toEqual([expect.objectContaining({ path: 'q', code: 'MATCHES' })]);
    // O % e o _ valem como letra: não listam os 10 mais recentes (sugestão do Crivo, 11b).
    for (const q of ['%%', '__']) {
      const wild = (await get(support.cookie, '/search', { q }).expect(200)).body as {
        weddings: unknown[];
        referrers: unknown[];
      };
      expect([wild.weddings.length, wild.referrers.length]).toEqual([0, 0]);
    }
  });

  it('RN04 - os valores da Visão geral: o mês em Brasília, a Ativação, e a Receita sem os juros do cartão e só com o pagamento aplicado no mês (pelo appliedAt, não pelo paidAt)', async () => {
    // Um mês antigo e sorteado: o kore_test é compartilhado, então o caso mede
    // a diferença antes e depois das próprias linhas (pelo reader, sem o cache).
    const year = 1980 + randomInt(30);
    // De maio a setembro: o antigo horário de verão de Brasília não chega lá (-03 o mês todo).
    const month = String(5 + randomInt(5)).padStart(2, '0');
    const monthStart = new Date(`${year}-${month}-01T03:00:00.000Z`); // 00:00 em Brasília
    const midMonth = new Date(`${year}-${month}-15T15:00:00.000Z`);
    const reader = app.get<AdminInsightsReader>(ADMIN_INSIGHTS_READER);
    const before = await reader.overview({ role: 'admin', now: midMonth });
    expect(before.month).toBe(`${year}-${month}`);

    const ana = await signedInUser({ app });
    // No primeiro minuto do mês em Brasília: conta. Um milissegundo antes: é do mês anterior.
    const inside = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({ where: { id: inside.weddingId }, data: { createdAt: monthStart } });
    const outside = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: outside.weddingId },
      data: { createdAt: new Date(monthStart.getTime() - 1) },
    });
    // Publicado no cartão em 12x (com juros) e aplicado no meio do mês.
    const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
    const eventDate = addMonths({ day: today, months: 2 });
    const paid = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: paid.weddingId },
      data: { eventDate: new Date(`${eventDate}T00:00:00Z`) },
    });
    const created = expectStatus(
      await payForPublication({
        app,
        cookie: ana.cookie,
        weddingId: paid.weddingId,
        endDate: addMonths({ day: eventDate, months: 3 }),
        installments: 12,
      }),
      201,
    );
    const paymentId = created.body.paymentId as string;
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'confirm' }), 200);
    await db.wedding.update({
      where: { id: paid.weddingId },
      data: { createdAt: midMonth, publishedAt: midMonth },
    });
    // Pago no mês anterior e aplicado neste: a Receita conta pelo appliedAt.
    const payment = await db.payment.update({
      where: { id: paymentId },
      data: { paidAt: new Date(monthStart.getTime() - 5 * DAY_MS), appliedAt: midMonth },
    });
    expect(payment.installmentInterestCents).toBeGreaterThan(0);
    // Pago neste mês e não aplicado (sem destino): fica fora da Receita.
    const orphan = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: orphan.weddingId },
      data: { eventDate: new Date(`${eventDate}T00:00:00Z`) },
    });
    const orphanPayment = expectStatus(
      await payForPublication({
        app,
        cookie: ana.cookie,
        weddingId: orphan.weddingId,
        endDate: addMonths({ day: eventDate, months: 3 }),
      }),
      201,
    ).body.paymentId as string;
    expectStatus(await devPaymentEvent({ app, paymentId: orphanPayment, event: 'confirm' }), 200);
    await db.wedding.update({
      where: { id: orphan.weddingId },
      data: {
        status: 'draft',
        endDate: null,
        paidThrough: null,
        publicationSource: null,
        publishedAt: null,
        createdAt: new Date(monthStart.getTime() - 40 * DAY_MS),
      },
    });
    await db.commission.deleteMany({ where: { paymentId: orphanPayment } });
    await db.payment.update({
      where: { id: orphanPayment },
      data: { paidAt: midMonth, appliedAt: null },
    });

    const after = await reader.overview({ role: 'admin', now: midMonth });
    // Os números do mês contam do início dele em diante (o "agora" de verdade é
    // o mês corrente): com o mês antigo, entram as linhas que as outras suítes
    // gravam em paralelo. O gráfico é o mês fechado: é por ele que se mede.
    const point = (
      overview: typeof after,
      chart: 'created' | 'published' | 'activated' | 'revenueCents',
      at: number,
    ) => overview.charts[chart]!.at(at)!.value;
    expect(point(after, 'created', -1) - point(before, 'created', -1)).toBe(2);
    // O de um milissegundo antes ficou no mês anterior.
    expect(point(after, 'created', -2) - point(before, 'created', -2)).toBe(1);
    expect(point(after, 'published', -1) - point(before, 'published', -1)).toBe(1);
    // A Receita sem os juros do cartão.
    expect(point(after, 'revenueCents', -1) - point(before, 'revenueCents', -1)).toBe(
      payment.amountCents - payment.installmentInterestCents,
    );
    // Nem o mês do paidAt do aplicado nem o não aplicado mudam a Receita.
    expect(point(after, 'revenueCents', -2) - point(before, 'revenueCents', -2)).toBe(0);
    expect(
      after.revenue!.publicationsCents - before.revenue!.publicationsCents,
    ).toBeGreaterThanOrEqual(payment.amountCents - payment.installmentInterestCents);
    // A Ativação é a coorte do mês sobre os criados nele, com uma casa.
    expect(point(after, 'activated', -1) - point(before, 'activated', -1)).toBe(1);
    expect(after.activationPercent).toBe(
      Math.round((point(after, 'activated', -1) / point(after, 'created', -1)) * 1000) / 10,
    );
  });

  it('RN04 - o pagamento aplicado no meio da Visão geral: a Receita do mês e a do gráfico são do mesmo instante', async () => {
    const reader = app.get<AdminInsightsReader>(ADMIN_INSIGHTS_READER);
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
    const eventDate = addMonths({ day: today, months: 2 });
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: new Date(`${eventDate}T00:00:00Z`) },
    });
    const created = expectStatus(
      await payForPublication({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate: addMonths({ day: eventDate, months: 3 }),
      }),
      201,
    );
    const paymentId = created.body.paymentId as string;
    expectStatus(await devPaymentEvent({ app, paymentId, event: 'confirm' }), 200);
    // Um mês futuro e sorteado: o de hoje mudaria com outra suíte ao lado, e num antigo o
    // pagamento já contaria, porque a Receita do mês soma tudo desde o começo dele.
    const now = new Date(Date.UTC(2100 + randomInt(700), 4 + randomInt(5), 15, 15));
    const read = () => reader.overview({ role: 'admin', now });

    const before = await read();
    const during = await writeBetweenReads({
      before: /to_char\(m.*amount_cents/s,
      write: () => db.payment.update({ where: { id: paymentId }, data: { appliedAt: now } }),
      read,
    });
    expect(during).toEqual(before);
    expect((await read()).revenue!.publicationsCents).toBeGreaterThan(
      before.revenue!.publicationsCents,
    );
  });

  it('RN04 (decisão 374(1)) - a Ativação é a coorte da criação: dos criados no mês, os que já publicaram, mesmo depois e mesmo expurgados; nunca passa de 100%', async () => {
    // Outra faixa de anos antigos que a do caso acima, medida pela diferença.
    const year = 1950 + randomInt(30);
    const month = 5 + randomInt(4); // maio a agosto: o mês seguinte também fica em -03
    const at = (monthNumber: number, day: number) =>
      new Date(Date.UTC(year, monthNumber - 1, day, 15));
    const now = at(month + 1, 15);
    const reader = app.get<AdminInsightsReader>(ADMIN_INSIGHTS_READER);
    const before = await reader.overview({ role: 'support', now });

    const ana = await signedInUser({ app });
    const wedding = async (createdAt: Date, publishedAt: Date | null) => {
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      await db.wedding.update({ where: { id: weddingId }, data: { createdAt, publishedAt } });
      return weddingId;
    };
    // A coorte do mês: um publicado no mês seguinte, um expurgado que publicou, um que não.
    await wedding(at(month, 10), at(month + 1, 5));
    const purged = await wedding(at(month, 11), at(month, 20));
    await wedding(at(month, 12), null);
    await db.$transaction((tx) => purgeWeddingData({ tx, weddingId: purged, now }));
    // Criados no mês anterior e publicados neste e no seguinte: não são desta coorte.
    await wedding(at(month - 1, 10), at(month, 5));
    await wedding(at(month - 1, 11), at(month + 1, 5));

    const after = await reader.overview({ role: 'support', now });
    const delta = (chart: 'created' | 'published' | 'activated', index: number) =>
      after.charts[chart].at(index)!.value - before.charts[chart].at(index)!.value;
    expect([delta('created', -2), delta('activated', -2)]).toEqual([3, 2]);
    expect([delta('created', -3), delta('activated', -3)]).toEqual([2, 2]);
    // O mês corrente publicou dois, sem criar nenhum: a barra conta, a coorte não.
    expect([delta('published', -1), delta('created', -1), delta('activated', -1)]).toEqual([
      2, 0, 0,
    ]);
    for (const [index, point] of after.charts.activated.entries())
      expect(point.value).toBeLessThanOrEqual(after.charts.created[index].value);
    // O cartão é a coorte do mês corrente: aqui, o próprio mês dos três criados.
    const closed = await reader.overview({ role: 'support', now: at(month, 28) });
    const [created, activated] = [
      closed.charts.created.at(-1)!.value,
      closed.charts.activated.at(-1)!.value,
    ];
    expect(closed.activationPercent).toBe(Math.round((activated / created) * 1000) / 10);
    expect(closed.activationPercent).toBeLessThanOrEqual(100);
  });

  it('RN04 - a taxa de resposta média: só os casamentos no ar (publicado, pós-evento e carência), com convidados e não bloqueados, com uma casa', async () => {
    // O kore_test é compartilhado e a média é de todos os casamentos: o caso roda
    // o reader numa transação que esconde as tabelas reais atrás de tabelas
    // temporárias (o pg_temp vem antes do public na busca) e desfaz tudo no fim.
    const rollback = new Error('rollback');
    let average: number | null | undefined;
    await db
      .$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE weddings (id uuid, status wedding_status, blocked_at timestamptz,
             created_at timestamptz, published_at timestamptz) ON COMMIT DROP`,
        );
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE wedding_stats (wedding_id uuid, guests_total int,
             rsvp_percent numeric(5,2)) ON COMMIT DROP`,
        );
        const rows: [string, string | null, number, string][] = [
          ['published', null, 10, '80.00'],
          ['post_event', null, 10, '60.00'],
          ['grace', null, 10, '33.33'],
          // Fora da média: bloqueado, sem convidados, rascunho e expirado.
          ['published', '2026-01-01T00:00:00Z', 10, '100.00'],
          ['published', null, 0, '0.00'],
          ['draft', null, 10, '100.00'],
          ['expired', null, 10, '100.00'],
        ];
        for (const [status, blockedAt, guests, percent] of rows) {
          const id = randomUUID();
          await tx.$executeRawUnsafe(
            `INSERT INTO weddings (id, status, blocked_at) VALUES ($1::uuid, $2::wedding_status, $3::timestamptz)`,
            id,
            status,
            blockedAt,
          );
          await tx.$executeRawUnsafe(
            `INSERT INTO wedding_stats VALUES ($1::uuid, $2, $3::numeric)`,
            id,
            guests,
            percent,
          );
        }
        const reader = new PrismaAdminInsightsReader(tx as unknown as BackofficePrismaService);
        average = (await reader.overview({ role: 'support', now: new Date() })).rsvpAveragePercent;
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    // (80 + 60 + 33,33) / 3 = 57,776…
    expect(average).toBe(57.8);
  });

  it('RN11 - o Log da aplicação filtra por casamento e ação e fica nos últimos 30 dias sem período', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const weddingId = randomUUID();
    await db.applicationLog.createMany({
      data: [
        {
          action: 'payment.refund_requested',
          actorKind: 'system',
          weddingId,
          // Com a hora da aplicação, como o filtro: a do banco (o default) pode
          // estar à frente no WSL, e a linha ficava fora do "até agora".
          createdAt: new Date(Date.now() - 1000),
          data: { amountCents: 33710, kind: 'publication' },
        },
        {
          action: 'payment.refund_requested',
          actorKind: 'system',
          weddingId,
          createdAt: new Date(Date.now() - 40 * DAY_MS),
          data: { amountCents: 100 },
        },
      ],
    });

    const asAdmin = await get(admin.cookie, '/logs', {
      weddingId,
      action: 'payment.refund_requested',
    }).expect(200);
    expect(asAdmin.body).toMatchObject({ total: 1, page: 1, pageSize: 50 });
    expect(asAdmin.body.items[0].data).toEqual({ amountCents: 33710, kind: 'publication' });

    const withPeriod = await get(admin.cookie, '/logs', {
      weddingId,
      from: new Date(Date.now() - 60 * DAY_MS).toISOString(),
    }).expect(200);
    expect(withPeriod.body.total).toBe(2);
    // O byte nulo no filtro de ação para na validação.
    const control = await get(admin.cookie, '/logs', {
      action: `payment.${String.fromCharCode(0)}`,
    }).expect(400);
    expect(control.body.errors).toEqual([
      expect.objectContaining({ path: 'action', code: 'MATCHES' }),
    ]);
  });

  it('RN11 (decisão 316(11)(c)) - cada linha traz o nome e o papel de quem agiu e o casal', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support', name: 'Bruno Tavares' });
    const ana = await signedInUser({ app, name: 'Ana Beatriz Moreira' });
    const juliana = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    const at = (seconds: number) => new Date(Date.now() - seconds * 1000);
    await db.applicationLog.createMany({
      data: [
        {
          action: 'wedding.blocked',
          actorKind: 'admin',
          actorUserId: support.userId,
          weddingId,
          createdAt: at(5),
        },
        {
          action: 'guest.created',
          actorKind: 'user',
          actorUserId: ana.userId,
          weddingId,
          createdAt: at(4),
        },
        {
          action: 'guest.updated',
          actorKind: 'user',
          actorUserId: juliana.userId,
          weddingId,
          createdAt: at(3),
        },
        // Sem casamento: o papel é o do indicador.
        {
          action: 'pix_key.changed',
          actorKind: 'user',
          actorUserId: juliana.userId,
          createdAt: at(2),
        },
        { action: 'wedding.expired', actorKind: 'system', weddingId, createdAt: at(1) },
      ],
    });

    const byWedding = await get(admin.cookie, '/logs', { weddingId }).expect(200);
    const rows = (
      byWedding.body.items as { action: string; actor: unknown; coupleNames: string | null }[]
    ).map(({ action, actor, coupleNames }) => ({ action, actor, coupleNames }));
    expect(rows).toEqual([
      { action: 'wedding.expired', actor: null, coupleNames: 'Ana & Marcos' },
      {
        action: 'guest.updated',
        actor: { name: 'Juliana Prado', role: 'collaborator', accountDeleted: false },
        coupleNames: 'Ana & Marcos',
      },
      {
        action: 'guest.created',
        actor: { name: 'Ana Beatriz Moreira', role: 'owner', accountDeleted: false },
        coupleNames: 'Ana & Marcos',
      },
      {
        action: 'wedding.blocked',
        actor: { name: 'Bruno Tavares', role: 'support', accountDeleted: false },
        coupleNames: 'Ana & Marcos',
      },
    ]);
    // Decisão 320(2): a aba Log do detalhe do casamento traz o mesmo actor.
    const tab = await get(admin.cookie, `/weddings/${weddingId}`, { tab: 'log' }).expect(200);
    const tabRows = (tab.body.log.items as { action: string; actor: unknown }[])
      .filter((item) => !item.action.startsWith('admin.'))
      .map(({ action, actor }) => ({ action, actor }));
    expect(tabRows).toEqual(rows.map(({ action, actor }) => ({ action, actor })));

    const byUser = await get(admin.cookie, '/logs', {
      userId: juliana.userId,
      action: 'pix_key.changed',
    }).expect(200);
    expect(byUser.body.items).toEqual([
      expect.objectContaining({
        actor: { name: 'Juliana Prado', role: 'planner', accountDeleted: false },
        coupleNames: null,
      }),
    ]);
  });

  it('RN02 e RN11 (decisões 69 e 275) - o suporte não lê dinheiro no log: sem as ações de Cobrança, Repasses, chave Pix e Configurações, e sem centavos em nenhum nível do JSON', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support' });
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    const nested = {
      reason: 'Ajuste combinado',
      amountCents: 1500,
      detail: { totalCentsBefore: 3000, items: [{ valueCents: 10, label: 'a' }] },
    };
    await db.applicationLog.createMany({
      data: [
        { action: 'commission.adjusted', actorKind: 'system', weddingId, data: nested },
        {
          action: 'payout.released',
          actorKind: 'system',
          weddingId,
          data: { amountCentsBefore: 5000, amountCentsAfter: 4000 },
        },
        {
          action: 'settings.referral_updated',
          actorKind: 'system',
          weddingId,
          data: { before: { payoutMinCents: 5000 }, after: { payoutMinCents: 6000 } },
        },
        { action: 'payment.refunded', actorKind: 'system', weddingId, data: { kind: 'x' } },
        { action: 'payments.exported', actorKind: 'system', weddingId, data: {} },
        { action: 'pix_key.changed', actorKind: 'system', weddingId, data: {} },
        { action: 'integration.tested', actorKind: 'system', weddingId, data: {} },
      ],
    });

    const asAdmin = await get(admin.cookie, '/logs', { weddingId }).expect(200);
    const adminPage = asAdmin.body as { total: number; items: { action: string; data: unknown }[] };
    expect(adminPage.total).toBe(7);
    const adminAdjusted = adminPage.items.find((item) => item.action === 'commission.adjusted');
    expect(adminAdjusted?.data).toEqual(nested);

    for (const path of ['/logs', `/weddings/${weddingId}`]) {
      const res = await get(
        support.cookie,
        path,
        path === '/logs' ? { weddingId } : { tab: 'log' },
      ).expect(200);
      const page = (path === '/logs' ? res.body : res.body.log) as {
        total: number;
        items: { action: string; data: unknown }[];
      };
      // A leitura da aba grava a própria linha (admin.wedding_viewed), que não é de dinheiro.
      const own = page.items.filter((item) => !item.action.startsWith('admin.'));
      expect(own.map((item) => item.action)).toEqual(['commission.adjusted']);
      expect(own[0].data).toEqual({
        reason: 'Ajuste combinado',
        detail: { items: [{ label: 'a' }] },
      });
      expect(JSON.stringify(page.items).toLowerCase()).not.toContain('cents');
    }
    const filtered = await get(support.cookie, '/logs', {
      weddingId,
      action: 'payout.released',
    }).expect(200);
    expect(filtered.body.total).toBe(0);
  });

  it('RN02 e RN11 (decisão 275, regressão do DoD) - o suporte não lê nenhum valor do payout.released nem do settings.referral_updated, com os valores aninhados', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support' });
    const weddingId = randomUUID();
    // Os formatos que o código grava (prisma-payout-admin.store e admin-settings.use-cases).
    const settingsBefore = {
      defaultRatePercent: 20,
      referralDiscountPercent: 10,
      commissionHoldDays: 30,
      payoutMinCents: 5123,
    };
    const settingsAfter = { ...settingsBefore, payoutMinCents: 6123 };
    await db.applicationLog.createMany({
      data: [
        {
          action: 'payout.released',
          actorKind: 'system',
          weddingId,
          entityType: 'payout',
          entityId: randomUUID(),
          data: { amountCentsBefore: 5123, amountCentsAfter: 4123 },
        },
        {
          action: 'settings.referral_updated',
          actorKind: 'system',
          weddingId,
          data: {
            before: settingsBefore,
            after: settingsAfter,
            changes: { payoutMinCents: { from: 5123, to: 6123 } },
            plannersUpdated: 0,
          },
        },
      ],
    });

    const asAdmin = await get(admin.cookie, '/logs', { weddingId }).expect(200);
    expect(textWithoutIds(asAdmin.body.items)).toContain('6123');

    for (const action of [undefined, 'payout.released', 'settings.referral_updated']) {
      const asSupport = await get(support.cookie, '/logs', {
        weddingId,
        ...(action ? { action } : {}),
      }).expect(200);
      const body = textWithoutIds(asSupport.body.items);
      for (const value of ['5123', '4123', '6123', 'Cents', 'cents'])
        expect(body).not.toContain(value);
    }
  });

  it('RN12 - os alertas de dinheiro só para o Admin; resolver grava quem resolveu e o log; o suporte não resolve o de dinheiro', async () => {
    const admin = await staffUser({ app, role: 'admin', name: 'Renata Lima' });
    const support = await staffUser({ app, role: 'support' });
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    const disputed = await db.alert.create({
      data: {
        type: 'payment_disputed',
        weddingId,
        entityType: 'payment',
        entityId: randomUUID(),
        data: { shortCode: 'P-0402' },
      },
    });
    const purge = await db.alert.create({
      data: {
        type: 'purge_failed',
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data: { error: 'RangeError' },
      },
    });

    const ids = async (cookie: string) =>
      ((await get(cookie, '/alerts').expect(200)).body.items as { id: string }[]).map(
        (item) => item.id,
      );
    const adminIds = await ids(admin.cookie);
    expect(adminIds).toEqual(expect.arrayContaining([disputed.id, purge.id]));
    const supportIds = await ids(support.cookie);
    expect(supportIds).toContain(purge.id);
    expect(supportIds).not.toContain(disputed.id);
    const asAdmin = await get(admin.cookie, '/alerts').expect(200);
    expect(asAdmin.body.openCount).toEqual(expect.any(Number));
    expect(
      (asAdmin.body.items as { id: string; coupleNames: string }[]).find(
        (item) => item.id === purge.id,
      ),
    ).toMatchObject({ coupleNames: 'Ana & Marcos', type: 'purge_failed', status: 'open' });

    expect(
      (await post(support.cookie, `/alerts/${disputed.id}/resolve`).expect(404)).body.error,
    ).toBe('ALERT_NOT_FOUND');
    await post(support.cookie, `/alerts/${purge.id}/resolve`).expect(200);
    expect((await post(support.cookie, `/alerts/${purge.id}/resolve`).expect(409)).body.error).toBe(
      'ALERT_ALREADY_RESOLVED',
    );
    await post(admin.cookie, `/alerts/${disputed.id}/resolve`).expect(200);
    expect(await db.alert.findUniqueOrThrow({ where: { id: disputed.id } })).toMatchObject({
      status: 'resolved',
      resolvedByUserId: admin.userId,
    });
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'alert.resolved', entityId: disputed.id, actorUserId: admin.userId },
    });
    const resolved = await get(admin.cookie, '/alerts', { status: 'resolved' }).expect(200);
    expect(
      (resolved.body.items as { id: string; resolvedByName: string }[]).find(
        (item) => item.id === disputed.id,
      ),
    ).toMatchObject({ resolvedByName: 'Renata Lima' });
  });
  it('decisão 415(3) - o filtro Usuário: acha por nome ou e-mail quem agiu; o suporte não descobre quem só agiu em linhas escondidas dele', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support' });
    const mark = `ator${randomUUID().slice(0, 8)}`;
    const person = async (name: string, actions: string[]) => {
      const user = await signedInUser({ app, name: `${name} ${mark}` });
      if (actions.length)
        await db.applicationLog.createMany({
          data: actions.map((action) => ({ action, actorKind: 'user', actorUserId: user.userId })),
        });
      return user;
    };
    const ana = await person('Ana', ['guest.created', 'guest.updated']);
    // Só em ações de dinheiro, uma de cada prefixo escondido do suporte.
    const bruno = await person('Bruno', [
      'payment.refunded',
      'payments.exported',
      'payout.released',
      'pix_key.changed',
      'settings.referral_updated',
      'integration.tested',
    ]);
    const carla = await person('Carla', ['payout.released', 'commission.adjusted']);
    await person('Davi', []);

    type Found = { items: { userId: string; name: string; email: string }[]; total: number };
    const actors = async (cookie: string, q: string) =>
      (await get(cookie, '/logs/actors', { q }).expect(200)).body as Found;

    const asAdmin = await actors(admin.cookie, mark.toUpperCase());
    expect(asAdmin).toEqual({
      items: [ana, bruno, carla].map((user, index) => ({
        userId: user.userId,
        name: `${['Ana', 'Bruno', 'Carla'][index]} ${mark}`,
        email: user.email,
        accountDeleted: false,
      })),
      total: 3,
    });
    const asSupport = await actors(support.cookie, mark);
    expect(asSupport.items.map((item) => item.userId)).toEqual([ana.userId, carla.userId]);
    expect(asSupport.total).toBe(2);
    // Nem pelo e-mail inteiro.
    expect(await actors(support.cookie, bruno.email)).toEqual({ items: [], total: 0 });
    expect((await actors(admin.cookie, bruno.email)).total).toBe(1);

    // RN03: o termo vai ao log só em hash.
    const logs = await db.applicationLog.findMany({
      where: { action: 'admin.search', actorUserId: support.userId },
    });
    expect(logs).toHaveLength(2);
    for (const log of logs) {
      expect(log.ipHash).toEqual(expect.any(String));
      expect(log.data).toMatchObject({ role: 'support', termHash: expect.any(String) });
      expect(JSON.stringify(log.data)).not.toContain(mark);
      expect(JSON.stringify(log.data)).not.toContain(bruno.email);
    }
    await get(support.cookie, '/logs/actors', { q: 'a' }).expect(400);
    await get(support.cookie, '/logs/actors', { q: 'a'.repeat(101) }).expect(400);
    await get(support.cookie, '/logs/actors').expect(400);
    for (const q of ['%%', '__']) expect((await actors(admin.cookie, q)).total).toBe(0);
    expect((await get(ana.cookie, '/logs/actors', { q: mark }).expect(403)).body.error).toBe(
      'STAFF_ONLY',
    );
  });

  it('decisão 415(3) - no máximo 25 pessoas, com o total de quem bate', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const mark = `lote${randomUUID().slice(0, 8)}`;
    for (let index = 0; index < 26; index++) {
      const user = await db.user.create({
        data: {
          email: `${mark}.${index}@kore.local`,
          name: `Pessoa ${String(index).padStart(2, '0')}`,
        },
      });
      await db.applicationLog.create({
        data: { action: 'guest.created', actorKind: 'user', actorUserId: user.id },
      });
    }
    const found = (await get(admin.cookie, '/logs/actors', { q: mark }).expect(200)).body;
    expect(found.items).toHaveLength(25);
    expect(found.total).toBe(26);
    expect(found.items[0].name).toBe('Pessoa 00');
  });

  it('decisão 415(3) - actorKind=system traz só o automático e não combina com userId', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const ana = await signedInUser({ app });
    const weddingId = randomUUID();
    await db.applicationLog.createMany({
      data: [
        { action: 'wedding.expired', actorKind: 'system', weddingId },
        { action: 'guest.created', actorKind: 'user', actorUserId: ana.userId, weddingId },
      ],
    });
    const system = await get(admin.cookie, '/logs', { weddingId, actorKind: 'system' }).expect(200);
    expect((system.body.items as { action: string }[]).map((item) => item.action)).toEqual([
      'wedding.expired',
    ]);
    const both = await get(admin.cookie, '/logs', {
      actorKind: 'system',
      userId: ana.userId,
    }).expect(400);
    expect(both.body.errors).toEqual([
      { path: 'actorKind', code: 'NOT_WITH', params: { other: 'userId' } },
    ]);
    await get(admin.cookie, '/logs', { actorKind: 'user' }).expect(400);
  });

  it('decisão 415(8) - na leitura: o shortCode do webhook_failure, o weddingBlocked da linha e o alerta antigo sem o id de quem trocou', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    const today = localDate({ at: new Date(), timezone: 'America/Sao_Paulo' });
    const eventDate = addMonths({ day: today, months: 2 });
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: new Date(`${eventDate}T00:00:00Z`) },
    });
    const paymentId = expectStatus(
      await payForPublication({
        app,
        cookie: ana.cookie,
        weddingId,
        endDate: addMonths({ day: eventDate, months: 3 }),
      }),
      201,
    ).body.paymentId as string;
    const { shortCode } = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const failure = await db.alert.create({
      data: {
        type: 'webhook_failure',
        weddingId,
        entityType: 'payment',
        entityId: paymentId,
        data: { reason: 'charge_not_found', paymentStatus: 'pending' },
      },
    });
    const unknown = await db.alert.create({
      data: {
        type: 'webhook_failure',
        entityType: 'gateway_charge',
        entityId: `pay_${randomUUID()}`,
        data: { reason: 'charge_without_payment' },
      },
    });
    const legacy = await db.alert.create({
      data: {
        type: 'access_email_changed',
        weddingId,
        entityType: 'user',
        entityId: ana.userId,
        data: { byRole: 'support', repeatWithin7Days: false },
      },
    });
    const rows = async () => {
      const items = (await get(admin.cookie, '/alerts').expect(200)).body.items as {
        id: string;
        weddingBlocked: boolean;
        data: unknown;
      }[];
      return [failure, unknown, legacy].map((alert) => items.find((item) => item.id === alert.id));
    };
    let [paid, orphan, old] = await rows();
    expect(paid).toMatchObject({
      weddingBlocked: false,
      data: { reason: 'charge_not_found', paymentStatus: 'pending', shortCode },
    });
    expect(orphan).toMatchObject({
      weddingBlocked: false,
      data: { reason: 'charge_without_payment', shortCode: null },
    });
    expect(old?.data).toEqual({ byRole: 'support', repeatWithin7Days: false, byName: null });

    await db.wedding.update({
      where: { id: weddingId },
      data: { blockedAt: new Date(), blockedByUserId: admin.userId },
    });
    [paid, orphan, old] = await rows();
    expect([paid?.weddingBlocked, orphan?.weddingBlocked, old?.weddingBlocked]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('Chave Pix do casal RN13 e decisão 437(4) - o pix_key_shared de outro casamento traz o outro casal na leitura; nulo no expurgado e no que não existe; com a chave de indicador, sem o campo', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const support = await staffUser({ app, role: 'support' });
    const wedding = async () => {
      const owner = await signedInUser({ app });
      return (await seedWedding({ db, ownerId: owner.userId })).weddingId;
    };
    const [weddingId, otherId, purgedId] = [await wedding(), await wedding(), await wedding()];
    await db.partner.updateMany({
      where: { weddingId: otherId, slot: 1 },
      data: { displayName: 'Luana Prado' },
    });
    await db.partner.updateMany({
      where: { weddingId: otherId, slot: 2 },
      data: { displayName: 'Caetano Reis' },
    });
    await db.$transaction((tx) => purgeWeddingData({ tx, weddingId: purgedId, now: new Date() }));
    // Um alerta aberto por casamento (índice parcial): cada caso no seu.
    const shared = async (data: Record<string, string>) => {
      const id = await wedding();
      return db.alert.create({
        data: { type: 'pix_key_shared', weddingId: id, entityType: 'wedding', entityId: id, data },
      });
    };
    const other = await db.alert.create({
      data: {
        type: 'pix_key_shared',
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data: { source: 'wedding', otherWeddingId: otherId },
      },
    });
    const purged = await shared({ source: 'wedding', otherWeddingId: purgedId });
    const missing = await shared({ source: 'wedding', otherWeddingId: randomUUID() });
    const referrerId = randomUUID();
    const referrer = await shared({ source: 'referrer', referrerId });

    type Row = { id: string; coupleNames: string | null; data: unknown };
    const read = async (cookie: string) =>
      (await get(cookie, '/alerts').expect(200)).body.items as Row[];
    const items = await read(admin.cookie);
    const row = (id: string) => items.find((item) => item.id === id);

    expect(row(other.id)).toMatchObject({ coupleNames: 'Ana & Marcos' });
    expect(row(other.id)?.data).toEqual({
      source: 'wedding',
      otherWeddingId: otherId,
      otherCoupleNames: 'Luana & Caetano',
    });
    expect(row(purged.id)?.data).toEqual({
      source: 'wedding',
      otherWeddingId: purgedId,
      otherCoupleNames: null,
    });
    expect(row(missing.id)?.data).toMatchObject({ otherCoupleNames: null });
    expect(row(referrer.id)?.data).toEqual({ source: 'referrer', referrerId });
    // Nada é gravado no alerta, e o suporte continua sem vê-lo.
    expect((await db.alert.findUniqueOrThrow({ where: { id: other.id } })).data).toEqual({
      source: 'wedding',
      otherWeddingId: otherId,
    });
    const hidden = [other.id, purged.id, missing.id, referrer.id];
    expect((await read(support.cookie)).filter((item) => hidden.includes(item.id))).toEqual([]);
  });

  it('Conta RN11 - cada alerta com o nome do indicador traz a marca da conta excluída', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const seller = await seedReferrer({ db, kind: 'seller', name: 'Lucas Andrade' });
    const { id } = await db.referrer.findUniqueOrThrow({ where: { userId: seller.userId } });
    await markAccountDeleted({ db, userId: seller.userId });
    const alerts = [
      { type: 'manual_adjustment' as const, entityId: randomUUID(), data: { referrerId: id } },
      { type: 'pix_key_churn' as const, entityId: id, data: { changes: 3 } },
      { type: 'referrer_possible_return' as const, entityId: id, data: {} },
    ];
    for (const alert of alerts)
      await db.alert.create({ data: { entityType: 'referrer', ...alert } });

    const items = (await get(admin.cookie, '/alerts').expect(200)).body.items as {
      type: string;
      entityId: string;
      data: unknown;
    }[];

    for (const { type, entityId } of alerts)
      expect(
        items.find((item) => item.type === type && item.entityId === entityId)?.data,
      ).toMatchObject({ referrerNameAccountDeleted: true });
  });

  it('decisão 441(1) - o pix_key_churn traz o indicador: o id e o nome (a Prado Assessoria, ou o nome da conta), lidos na hora; o alerta grava só a contagem', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const planner = await seedReferrer({ db, kind: 'planner', name: 'Prado Assessoria' });
    const seller = await seedReferrer({ db, kind: 'seller', name: 'Lucas Andrade' });
    const referrerIdOf = async (userId: string) =>
      (await db.referrer.findUniqueOrThrow({ where: { userId } })).id;
    const [plannerId, sellerId] = [
      await referrerIdOf(planner.userId),
      await referrerIdOf(seller.userId),
    ];
    for (const id of [plannerId, sellerId])
      await db.alert.create({
        data: { type: 'pix_key_churn', entityType: 'referrer', entityId: id, data: { changes: 3 } },
      });

    const items = (await get(admin.cookie, '/alerts').expect(200)).body.items as {
      entityId: string;
      data: unknown;
    }[];

    expect(items.find((item) => item.entityId === plannerId)?.data).toEqual({
      changes: 3,
      referrerId: plannerId,
      referrerName: 'Prado Assessoria',
      referrerNameAccountDeleted: false,
    });
    expect(items.find((item) => item.entityId === sellerId)?.data).toEqual({
      changes: 3,
      referrerId: sellerId,
      referrerName: 'Lucas Andrade',
      referrerNameAccountDeleted: false,
    });
    expect(
      (await db.alert.findFirstOrThrow({ where: { type: 'pix_key_churn', entityId: sellerId } }))
        .data,
    ).toEqual({ changes: 3 });
  });
});
