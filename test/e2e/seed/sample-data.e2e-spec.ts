import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { SAMPLE_ACCOUNT_CASES } from '@/cli/seed/sample-account';
import type { Prisma } from '@/generated/prisma/client';
import { upsertAccountCases } from '@/cli/seed/seed-account';
import { SAMPLE_PAYMENTS } from '@/cli/seed/sample-commerce';
import { SAMPLE_EMAIL_DOMAIN } from '@/cli/seed/sample-data';
import { SAMPLE_SUPPORT_ALERT } from '@/cli/seed/sample-situations';
import { seedSampleData } from '@/cli/seed/seed-sample-data';
import type { SeedCrypto } from '@/cli/seed/seed-crypto';
import { FIELD_CIPHER } from '@/shared/crypto/application/field-cipher.port';
import { PIX_KEY_HASHER } from '@/shared/crypto/application/pix-key-hasher.port';
import { TAX_ID_HASHER } from '@/shared/crypto/application/tax-id-hasher.port';
import { parseBrCode } from '@/shared/kernel/pix/br-code';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { openSession, staffUser } from '../support/harness/sessions';

const SAMPLE_SLUGS = ['ana-e-marcos', 'juliana-e-tiago', 'bianca-e-henrique', 'fernanda-e-joao'];

/** pnpm db:seed (decisão 181), no banco de teste: idempotente e pronto para o E2E do app. */
describe('Dados de exemplo do Kore (seed da Fase 0; banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let crypto: SeedCrypto;
  const appUrl = 'http://localhost:5173';

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    crypto = {
      cipher: app.get(FIELD_CIPHER),
      taxIdHasher: app.get(TAX_ID_HASHER),
      pixKeyHasher: app.get(PIX_KEY_HASHER),
    };
  });

  afterAll(async () => {
    await app?.close();
  });

  const run = () =>
    seedSampleData({
      db,
      termsVersion: '2026-09',
      confidentialityVersion: '2026-12',
      appEnv: 'test',
      appUrl,
      crypto,
      now: new Date(),
    });
  const sampleReferrers = { user: { email: { endsWith: `@${SAMPLE_EMAIL_DOMAIN}` } } };
  /** Os alertas de exemplo apontam para o indicador (sem FK) e para o ajuste do Admin. */
  const sampleAlertEntityIds = async () => [
    ...(await db.referrer.findMany({ where: sampleReferrers, select: { id: true } })).map(
      ({ id }) => id,
    ),
    ...(
      await db.commissionAdjustment.findMany({
        where: { referrer: sampleReferrers },
        select: { id: true },
      })
    ).map(({ id }) => id),
  ];
  const sampleWeddings = { createdBy: { email: { endsWith: `@${SAMPLE_EMAIL_DOMAIN}` } } };
  /**
   * A cortesia em vigor de Ana e Marcos: parte do fim do pagamento e leva à data de saída do ar
   * de hoje. Não é a de criação mais nova: os casos que rodam o seed dias depois gravam outras,
   * no futuro, e elas ficam (courtesy_extensions só recebe INSERT).
   */
  const currentCourtesy = async () => {
    const ana = await db.wedding.findUniqueOrThrow({
      where: { slug: 'ana-e-marcos' },
      include: { payments: { where: { kind: 'publication' } } },
    });
    return db.courtesyExtension.findFirstOrThrow({
      where: {
        weddingId: ana.id,
        previousEndDate: ana.payments[0].periodEnd,
        newEndDate: ana.endDate!,
      },
    });
  };

  it('decisão 181 - rodar duas vezes deixa o mesmo estado (idempotente), com os mesmos links em local e test', async () => {
    const first = await run();
    const counts = async () => ({
      users: await db.user.count({ where: { email: { endsWith: `@${SAMPLE_EMAIL_DOMAIN}` } } }),
      weddings: await db.wedding.count({ where: sampleWeddings }),
      memberships: await db.membership.count({
        where: { removedAt: null, wedding: sampleWeddings },
      }),
      parties: await db.party.count({ where: { wedding: sampleWeddings } }),
      guests: await db.guest.count({ where: { wedding: sampleWeddings } }),
      tags: await db.tag.count({ where: { wedding: sampleWeddings } }),
      plannerTemplates: await db.plannerTemplate.count({
        where: {
          planner: { referrer: { user: { email: { endsWith: `@${SAMPLE_EMAIL_DOMAIN}` } } } },
        },
      }),
      payments: await db.payment.count({ where: { wedding: sampleWeddings } }),
      commissions: await db.commission.count({ where: { wedding: sampleWeddings } }),
      payouts: await db.payout.count({ where: { referrer: sampleReferrers } }),
      adjustments: await db.commissionAdjustment.count({ where: { referrer: sampleReferrers } }),
      pixKeys: await db.referrerPixKey.count({ where: { referrer: sampleReferrers } }),
      alerts: await db.alert.count({ where: { entityId: { in: await sampleAlertEntityIds() } } }),
      seatingTables: await db.seatingTable.count({ where: { wedding: sampleWeddings } }),
      pendingInvitations: await db.accessInvitation.count({
        where: {
          wedding: sampleWeddings,
          acceptedAt: null,
          declinedAt: null,
          revokedAt: null,
          supersededAt: null,
        },
      }),
    });
    const before = await counts();

    const second = await run();

    expect(await counts()).toEqual(before);
    expect(second).toEqual(first);
    expect(before.weddings).toBe(15);
    expect(before.pendingInvitations).toBe(5);
    expect(before.plannerTemplates).toBe(4);
    expect(before).toMatchObject({
      payments: 11,
      // 8 pagamentos com comissão: 2x de Ana, 6x de Sofia e as outras, uma parte por parcela.
      commissions: 20,
      payouts: 4,
      pixKeys: 5,
      alerts: 2,
    });
    // O ajuste do repasse pedido e, conforme o prazo do casamento no dia, o que completa o retido.
    expect(before.adjustments).toBeGreaterThanOrEqual(1);
    const invites = first.filter(({ key }) => key !== 'email-change-cancel');
    expect(invites.every(({ url }) => url.startsWith(`${appUrl}/convite/seed-`))).toBe(true);
  });

  it('Grupos (F1) - Ana vê os grupos de exemplo pela API, com o contato mascarado, e os números do casamento batem', async () => {
    await run();
    const ana = await db.user.findUniqueOrThrow({
      where: { email: `ana.moreira@${SAMPLE_EMAIL_DOMAIN}` },
    });
    const wedding = await db.wedding.findUniqueOrThrow({ where: { slug: 'ana-e-marcos' } });
    const cookie = await openSession({ app, userId: ana.id });

    const response = await request(app.getHttpServer())
      .get(`/v1/weddings/${wedding.id}/parties`)
      .query({ q: 'moreira' })
      .set('Cookie', cookie)
      .expect(200);

    expect(response.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Família Moreira',
          contact: expect.objectContaining({
            name: 'Célia Moreira',
            phoneMasked: '(19) 9****-3310',
          }),
          counts: { confirmed: 3, declined: 0, pending: 0, pendingPlusOnes: 0 },
          deliveryStatus: 'responded',
          tags: [expect.objectContaining({ name: 'Família da Ana' })],
        }),
        expect.objectContaining({ name: 'Vó Helena', contact: null }),
      ]),
    );
    const summary = response.body.summary as { guests: number; pending: number };
    expect(
      await db.weddingStats.findUniqueOrThrow({ where: { weddingId: wedding.id } }),
    ).toMatchObject({
      guestsTotal: summary.guests,
      pending: summary.pending,
      confirmed: 13,
      declined: 1,
      adultsConfirmed: 12,
      childrenConfirmed: 1,
    });
  });

  it('Mapa de mesas (F9) - a Mesa 4 com Sandra e Otávio, a Mesa 7 com a Família Moreira e cinco confirmados sem mesa; rodar de novo não duplica', async () => {
    await run();
    await run();
    const { id: weddingId } = await db.wedding.findUniqueOrThrow({
      where: { slug: 'ana-e-marcos' },
    });

    const tables = await db.seatingTable.findMany({
      where: { weddingId, deletedAt: null, name: { in: ['Mesa 4', 'Mesa 7'] } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, seats: true },
    });
    const seated = async (seatingTableId: string | null) =>
      (
        await db.guest.findMany({
          where: { weddingId, seatingTableId, deletedAt: null, rsvpStatus: 'confirmed' },
          select: { name: true },
        })
      )
        .map(({ name }) => name)
        .sort();

    expect(tables.map(({ name, seats }) => ({ name, seats }))).toEqual([
      { name: 'Mesa 4', seats: 8 },
      { name: 'Mesa 7', seats: 8 },
    ]);
    expect(await seated(tables[0].id)).toEqual(['Otávio Pires', 'Sandra Pires']);
    expect(await seated(tables[1].id)).toEqual(['Célia Moreira', 'Luiz Moreira', 'Pedro Moreira']);
    expect(await seated(null)).toEqual(
      expect.arrayContaining([
        'Eduardo Pires',
        'Gabriel Souza',
        'Larissa Mota',
        'Patrícia Gomes',
        'Rodrigo Alves',
      ]),
    );
  });

  it('Equipe do evento (F9; decisão 480(6)) - Carla com o acesso aceito em Ana e Marcos, convidada pela Juliana; o casal a vê na lista, e rodar de novo não duplica', async () => {
    await run();
    await run();
    const { id: weddingId } = await db.wedding.findUniqueOrThrow({
      where: { slug: 'ana-e-marcos' },
    });
    const userOf = (local: string) =>
      db.user.findUniqueOrThrow({ where: { email: `${local}@${SAMPLE_EMAIL_DOMAIN}` } });
    const [carla, juliana, ana] = [
      await userOf('carla'),
      await userOf('juliana.prado'),
      await userOf('ana.moreira'),
    ];
    const active = () => db.eventStaffAccess.findMany({ where: { weddingId, revokedAt: null } });

    expect(await active()).toEqual([
      expect.objectContaining({
        userId: carla.id,
        email: carla.email,
        status: 'accepted',
        grantedByUserId: juliana.id,
      }),
    ]);
    expect(carla).toMatchObject({ termsVersion: '2026-09', eventStaffTermsVersion: '2026-12' });
    expect(await db.membership.count({ where: { userId: carla.id } })).toBe(0);
    const get = async (userId: string, url: string) =>
      (
        await request(app.getHttpServer())
          .get(url)
          .set('Cookie', await openSession({ app, userId }))
          .expect(200)
      ).body as { data?: unknown[]; eventStaffAccesses?: unknown[] };
    const julianaMembership = await db.membership.findFirstOrThrow({
      where: { weddingId, userId: juliana.id, removedAt: null },
    });
    expect((await get(ana.id, `/v1/weddings/${weddingId}/event-staff`)).data).toEqual([
      expect.objectContaining({
        name: 'Carla Mendes',
        status: 'accepted',
        invitedByMembershipId: julianaMembership.id,
      }),
    ]);

    // A data do exemplo é fixa (14/11/2026) e a janela acaba; com a festa por vir, o acesso vale.
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: new Date(Date.now() + 60 * 86_400_000) },
    });
    expect((await get(carla.id, '/v1/me')).eventStaffAccesses).toEqual([
      expect.objectContaining({ weddingId, state: 'upcoming' }),
    ]);

    // Removida no ambiente, o seed devolve o acesso.
    await db.eventStaffAccess.updateMany({ where: { weddingId }, data: { revokedAt: new Date() } });
    await run();
    expect(await active()).toEqual([expect.objectContaining({ userId: carla.id })]);
  });

  it('Lixeira (F1) - Ana vê a lixeira de exemplo: o grupo com 4 convidados, o convidado sozinho e a tag, dentro do prazo', async () => {
    await run();
    const ana = await db.user.findUniqueOrThrow({
      where: { email: `ana.moreira@${SAMPLE_EMAIL_DOMAIN}` },
    });
    const wedding = await db.wedding.findUniqueOrThrow({ where: { slug: 'ana-e-marcos' } });
    const cookie = await openSession({ app, userId: ana.id });

    const response = await request(app.getHttpServer())
      .get(`/v1/weddings/${wedding.id}/trash`)
      .set('Cookie', cookie)
      .expect(200);

    // Sem a ordem: num banco que envelhece, o expurgo de outra suíte leva um item
    // vencido e o seed o recria como o excluído mais recente.
    expect(response.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'party', name: 'Amigos do vôlei', guests: 4 }),
        expect.objectContaining({ type: 'guest', name: 'Bruno Lima', partyName: 'Família Rocha' }),
        expect.objectContaining({ type: 'tag', name: 'Vizinhos', guests: 2 }),
        // O presente na lixeira vem do seed da F7.
        expect.objectContaining({ type: 'gift', name: 'Aparelho de fondue' }),
      ]),
    );
    expect(response.body.data).toHaveLength(4);
  });

  describe('seed da F7 (decisão 375; Dados de exemplo, Presentes)', () => {
    const anaWedding = async () =>
      db.wedding.findUniqueOrThrow({ where: { slug: 'ana-e-marcos' } });
    // Parte do zero (o banco de teste guarda o seed de outras rodadas): o primeiro
    // `run` do caso é que cria, e o que ele cria é o que se confere.
    beforeEach(async () => {
      const wedding = await db.wedding.findUnique({ where: { slug: 'ana-e-marcos' } });
      if (!wedding) return;
      await db.declaredGift.deleteMany({ where: { weddingId: wedding.id } });
      await db.notification.deleteMany({ where: { weddingId: wedding.id, type: 'gift' } });
      await db.gift.deleteMany({ where: { weddingId: wedding.id } });
      await db.pixKey.deleteMany({ where: { weddingId: wedding.id } });
      await db.sectionContent.deleteMany({
        where: { weddingId: wedding.id, section: { type: 'gifts' } },
      });
      await db.section.deleteMany({ where: { weddingId: wedding.id, type: 'gifts' } });
      await db.weddingStats.updateMany({
        where: { weddingId: wedding.id },
        data: { firstGiftDeclaredAt: null },
      });
    });
    const counts = async (weddingId: string) => ({
      sections: await db.section.count({ where: { weddingId, type: 'gifts' } }),
      keys: await db.pixKey.count({ where: { weddingId } }),
      gifts: await db.gift.count({ where: { weddingId } }),
      declared: await db.declaredGift.count({ where: { weddingId } }),
    });

    it('Ana e Marcos ganham a seção ligada, a chave ativa, os 3 presentes (a Cafeteira encerrada), o fondue na lixeira e os 23 informados ativos, um oculto e um desfeito; rodar de novo deixa o mesmo estado', async () => {
      // A seção já existe, desligada (o Editor, ou o seed de antes): o seed a liga.
      const wedding = await anaWedding();
      await db.section.create({
        data: {
          weddingId: wedding.id,
          type: 'gifts',
          position: 8,
          enabled: false,
          title: 'Presentes',
        },
      });
      await run();
      const before = await counts(wedding.id);

      await run();

      expect(await counts(wedding.id)).toEqual(before);
      expect(before).toEqual({ sections: 1, keys: 1, gifts: 4, declared: 25 });
      expect(
        await db.section.findFirstOrThrow({ where: { weddingId: wedding.id, type: 'gifts' } }),
      ).toMatchObject({ enabled: true, position: 8 });
      expect(await db.pixKey.findFirstOrThrow({ where: { weddingId: wedding.id } })).toMatchObject({
        keyType: 'email',
        status: 'active',
        holderName: 'Ana Beatriz Moreira',
        city: 'Campinas',
        keyMasked: expect.stringContaining('@exemplo.kore.local'),
      });
      const gifts = await db.gift.findMany({
        where: { weddingId: wedding.id },
        orderBy: { position: 'asc' },
      });
      expect(
        gifts.map((gift) => [gift.title, gift.closedAt !== null, gift.deletedAt !== null]),
      ).toEqual([
        ['Jogo de panelas', false, false],
        ['Lua de mel em Lisboa', false, false],
        ['Cafeteira', true, false],
        ['Aparelho de fondue', false, true],
      ]);
      // Na lixeira há 5 dias, a data relativa ao dia do seed.
      const fondue = gifts[3].deletedAt!.getTime();
      expect(Math.round((Date.now() - fondue) / 86_400_000)).toBe(5);
      const last = await db.declaredGift.findFirstOrThrow({
        where: { weddingId: wedding.id },
        orderBy: { createdAt: 'desc' },
      });
      expect(last).toMatchObject({
        amountCents: 50_000,
        message: 'Aproveitem muito!',
        giftTitle: 'Lua de mel em Lisboa',
      });
      expect(await db.party.findUniqueOrThrow({ where: { id: last.partyId! } })).toMatchObject({
        name: 'Família Rocha',
      });
      expect(await db.declaredGift.count({ where: { weddingId: wedding.id, message: null } })).toBe(
        24,
      );
      const weddingId = wedding.id;
      const active = { weddingId, hiddenAt: null, withdrawnAt: null };
      expect(await db.declaredGift.count({ where: active })).toBe(23);
      expect(await db.declaredGift.count({ where: { weddingId, hiddenAt: { not: null } } })).toBe(
        1,
      );
      expect(
        await db.declaredGift.count({ where: { weddingId, withdrawnAt: { not: null } } }),
      ).toBe(1);
      expect(
        (await db.weddingStats.findUniqueOrThrow({ where: { weddingId: wedding.id } }))
          .firstGiftDeclaredAt,
      ).not.toBeNull();
    });

    it('a API lê o que o seed gravou: o Dashboard, os Informados da Ana, o site público e o código Pix com a chave de exemplo', async () => {
      await run();
      const wedding = await anaWedding();
      const ana = await db.user.findUniqueOrThrow({
        where: { email: `ana.moreira@${SAMPLE_EMAIL_DOMAIN}` },
      });
      const cookie = await openSession({ app, userId: ana.id });
      const api = (path: string) => request(app.getHttpServer()).get(path).set('Cookie', cookie);

      const dashboard = await api(`/v1/weddings/${wedding.id}/dashboard`).expect(200);
      expect(dashboard.body.gifts).toEqual({ listed: 2, declared: 23, keyState: 'active' });
      const declared = await api(`/v1/weddings/${wedding.id}/declared-gifts`).expect(200);
      expect(declared.body.data).toHaveLength(23);
      expect(declared.body.data[0]).toMatchObject({
        partyName: 'Família Rocha',
        amountCents: 50_000,
      });
      const hidden = await api(`/v1/weddings/${wedding.id}/declared-gifts?hidden=true`).expect(200);
      expect(hidden.body.data).toHaveLength(1);
      // O aviso agrupado e não lido, e o e-mail já em dia (nada de exemplo sai).
      const central = await api(`/v1/me/notifications?weddingId=${wedding.id}`).expect(200);
      const notice = (
        central.body.items as { type: string; count: number; payload: { name: string }[] }[]
      ).find((item) => item.type === 'gift')!;
      expect(notice.count).toBe(3);
      expect(notice.payload.map((item) => item.name)).toContain('Família Rocha');
      const state = await db.notificationEmailState.findUniqueOrThrow({
        where: { userId_weddingId: { userId: ana.id, weddingId: wedding.id } },
      });
      expect(state.giftEmailedThrough!.toISOString()).toBe(
        (declared.body.data[0] as { createdAt: string }).createdAt,
      );
      const trash = await api(`/v1/weddings/${wedding.id}/trash`).expect(200);
      expect(JSON.stringify(trash.body)).toContain('Aparelho de fondue');

      const list = await request(app.getHttpServer())
        .get('/v1/sites/ana-e-marcos/gifts')
        .set('Origin', 'http://localhost:5174')
        .expect(200);
      expect(list.body.state).toBe('available');
      const panelas = (list.body.items as { id: string; title: string }[]).find(
        (item) => item.title === 'Jogo de panelas',
      )!;
      const code = await request(app.getHttpServer())
        .get(`/v1/sites/ana-e-marcos/gifts/${panelas.id}/pix-code`)
        .set('Origin', 'http://localhost:5174')
        .expect(200);
      expect(parseBrCode({ payload: code.body.copyPaste as string })).toMatchObject({
        key: 'pix.ana@exemplo.kore.local',
        holderName: 'Ana Beatriz Moreira',
      });
    });

    it('sem a cifra (onde não há o KMS local), o seed grava os presentes e deixa a chave de fora, sem apagar uma que já exista', async () => {
      await run();
      const wedding = await anaWedding();
      await seedSampleData({
        db,
        termsVersion: '2026-09',
        confidentialityVersion: '2026-12',
        appEnv: 'test',
        appUrl,
        crypto: null,
        now: new Date(),
      });
      expect(await counts(wedding.id)).toEqual({ sections: 1, keys: 1, gifts: 4, declared: 25 });
    });
  });

  it('decisão 181 - nenhum e-mail do seed sai do domínio de exemplo', async () => {
    await run();

    const emails = [
      ...(await db.user.findMany({
        where: { memberships: { some: { wedding: { slug: { in: SAMPLE_SLUGS } } } } },
        select: { email: true },
      })),
      ...(await db.accessInvitation.findMany({
        where: { wedding: sampleWeddings, email: { not: null } },
        select: { email: true },
      })),
    ].map(({ email }) => email ?? '');

    expect(emails.length).toBeGreaterThan(0);
    expect(emails.every((email) => email.endsWith(`@${SAMPLE_EMAIL_DOMAIN}`))).toBe(true);
  });

  it('DoD da F3 - os casamentos publicados, em carência e expirado nascem com as datas de vida (endDate, paidThrough, graceUntil, expiredAt, publishedAt)', async () => {
    await run();
    const bySlug = async (slug: string) =>
      db.wedding.findUniqueOrThrow({
        where: { slug },
        select: {
          status: true,
          publishedAt: true,
          endDate: true,
          paidThrough: true,
          graceUntil: true,
          expiredAt: true,
          purgeAt: true,
        },
      });
    const published = await bySlug('paula-e-diego');
    expect(published).toMatchObject({ status: 'post_event', publishedAt: expect.any(Date) });
    expect(published.endDate!.getTime()).toBeGreaterThan(Date.now());
    expect(await bySlug('sofia-e-matheus')).toMatchObject({
      status: 'grace',
      graceUntil: expect.any(Date),
      expiredAt: null,
    });
    expect(await bySlug('natalia-e-vinicius')).toMatchObject({
      status: 'expired',
      expiredAt: expect.any(Date),
      purgeAt: expect.any(Date),
    });
    expect(await bySlug('camila-e-leticia')).toMatchObject({ status: 'draft', endDate: null });
  });

  it('RN14 e decisão 174 - Juliana tem dois perfis (casal e cerimonialista) e 12 casamentos como colaboradora', async () => {
    await run();
    const juliana = await db.user.findUniqueOrThrow({
      where: { email: `juliana.prado@${SAMPLE_EMAIL_DOMAIN}` },
    });
    const cookie = await openSession({ app, userId: juliana.id });

    const me = await request(app.getHttpServer()).get('/v1/me').set('Cookie', cookie).expect(200);

    expect(me.body).toMatchObject({
      profiles: ['couple', 'planner'],
      planner: { organization: 'Prado Assessoria', weddingsCount: 12 },
      referrer: { kind: 'planner', referralCode: 'juliana-prado' },
    });
  });

  it('Modelos RN01 e decisão 312(2) - os Modelos de Juliana Prado: um de cada aba e o Padrão Prado Assessoria, do mais novo para o mais antigo', async () => {
    await run();
    const juliana = await db.user.findUniqueOrThrow({
      where: { email: `juliana.prado@${SAMPLE_EMAIL_DOMAIN}` },
    });
    const cookie = await openSession({ app, userId: juliana.id });

    const { body } = await request(app.getHttpServer())
      .get('/v1/me/planner-templates')
      .set('Cookie', cookie)
      .expect(200);

    expect(body).toEqual([
      expect.objectContaining({
        kind: 'appearance',
        name: 'Padrão Prado Assessoria',
        createdAt: '2026-09-01T12:00:00.000Z',
        content: {
          fontPairKey: 'classico',
          starterPaletteKey: 'salvia',
          primaryColor: '#566C4B',
          accentColor: '#C9A66B',
          backgroundMode: 'light',
        },
      }),
      expect.objectContaining({
        kind: 'appearance',
        name: 'Romântico · Sálvia · Creme',
        createdAt: '2026-08-21T12:00:00.000Z',
        content: expect.objectContaining({ fontPairKey: 'romantico', backgroundMode: 'cream' }),
      }),
      expect.objectContaining({
        kind: 'faq',
        name: 'FAQ: cerimônia ao ar livre',
        createdAt: '2026-07-03T12:00:00.000Z',
        content: { questions: expect.arrayContaining([expect.anything()]) },
      }),
      expect.objectContaining({
        kind: 'section_content',
        sectionType: 'story',
        name: 'Nossa história: tom acolhedor',
        createdAt: '2026-06-12T12:00:00.000Z',
        locale: 'pt-BR',
      }),
    ]);
    expect((body[2] as { content: { questions: unknown[] } }).content.questions).toHaveLength(3);
  });

  it('os convites do E2E abrem pela API: do casal pela cerimonialista, o link sem e-mail e o de cerimonialista pelo casal', async () => {
    const invitations = await run();
    const read = (url: string) =>
      request(app.getHttpServer()).get(
        `/v1/access-invitations/${new URL(url).pathname.split('/').pop() ?? ''}`,
      );
    const urlOf = (text: string) => invitations.find(({ key }) => key.includes(text))?.url ?? '';

    expect((await read(urlOf('Fernanda e João')).expect(200)).body).toMatchObject({
      kind: 'couple',
      invitedBy: { name: 'Prado Assessoria', role: 'planner' },
      wedding: { names: 'Fernanda & João' },
    });
    expect((await read(urlOf('link do casal')).expect(200)).body).toMatchObject({
      kind: 'couple',
      email: null,
    });
    expect((await read(urlOf('cerimonialista')).expect(200)).body).toMatchObject({
      kind: 'planner',
      invitedBy: { name: 'Bianca', role: 'owner' },
    });
  });

  it('decisão 312(2) - Gabriela e Rafael e Isabela e André partem do Padrão Prado Assessoria; os outros ficam com a aparência padrão', async () => {
    await run();
    await run();
    const appearanceOf = (slug: string) =>
      db.wedding.findUniqueOrThrow({
        where: { slug },
        select: {
          fontPairKey: true,
          starterPaletteKey: true,
          primaryColor: true,
          accentColor: true,
          backgroundMode: true,
        },
      });
    const prado = {
      fontPairKey: 'classico',
      starterPaletteKey: 'salvia',
      primaryColor: '#566C4B',
      accentColor: '#C9A66B',
      backgroundMode: 'light',
    };

    expect(await appearanceOf('gabriela-e-rafael')).toEqual(prado);
    expect(await appearanceOf('isabela-e-andre')).toEqual(prado);
    expect(await appearanceOf('beatriz-e-henrique')).toEqual({
      fontPairKey: 'romantico',
      starterPaletteKey: 'terracota',
      primaryColor: '#A94F37',
      accentColor: '#7A8B69',
      backgroundMode: 'cream',
    });
  });

  it('um endereço de exemplo que é de um casamento de verdade não é sobrescrito', async () => {
    await run();
    const anaEMarcos = await db.wedding.findUniqueOrThrow({ where: { slug: 'ana-e-marcos' } });
    const stranger = await db.user.create({ data: { email: `alguem.${Date.now()}@kore.local` } });
    await db.wedding.update({
      where: { id: anaEMarcos.id },
      data: { createdByUserId: stranger.id },
    });

    try {
      await expect(run()).rejects.toThrow(/ana-e-marcos/);
    } finally {
      await db.wedding.update({
        where: { id: anaEMarcos.id },
        data: { createdByUserId: anaEMarcos.createdByUserId },
      });
    }
  });

  it('decisão 181 - em homologação, tokens aleatórios a cada execução, e o anterior deixa de valer', async () => {
    const homolog = () =>
      seedSampleData({
        db,
        termsVersion: '2026-09',
        confidentialityVersion: '2026-12',
        appEnv: 'homolog',
        appUrl,
        crypto,
        now: new Date(),
      });
    const tokenOf = (url: string) => new URL(url).pathname.split('/').pop() ?? '';

    const first = await homolog();
    const second = await homolog();

    const [firstToken, secondToken] = [first, second].map((runs) => tokenOf(runs[0]?.url ?? ''));
    expect(firstToken).not.toMatch(/^seed-/);
    expect(secondToken).not.toBe(firstToken);
    await request(app.getHttpServer()).get(`/v1/access-invitations/${firstToken}`).expect(410);
    await request(app.getHttpServer()).get(`/v1/access-invitations/${secondToken}`).expect(200);
    await run(); // volta aos tokens fixos para os outros casos
  });

  describe('decisão 181(6) - código de indicação do seed nas mãos de outra conta', () => {
    /** Tira o lucas-andrade do vendedor de exemplo e o dá a uma conta de verdade. */
    async function strangerHoldsSellerCode() {
      await run();
      const lucas = await db.user.findUniqueOrThrow({
        where: { email: `lucas.andrade@${SAMPLE_EMAIL_DOMAIN}` },
      });
      await db.referrer.update({
        where: { userId: lucas.id },
        data: { referralCode: `lucas-provisorio-${Date.now()}` },
      });
      const stranger = await db.user.create({
        data: { email: `vendedor.${Date.now()}@kore.local`, name: 'Lucas Andrade' },
      });
      await db.referrer.create({
        data: {
          userId: stranger.id,
          kind: 'seller',
          referralCode: 'lucas-andrade',
          ratePercent: 20,
        },
      });
      return { lucasId: lucas.id, strangerId: stranger.id };
    }
    const codeOf = async (userId: string) =>
      (await db.referrer.findUniqueOrThrow({ where: { userId } })).referralCode;

    it('em local e test, o seed toma o código e a outra conta passa ao próximo sufixo', async () => {
      const { lucasId, strangerId } = await strangerHoldsSellerCode();

      await run();

      expect(await codeOf(lucasId)).toBe('lucas-andrade');
      expect(await codeOf(strangerId)).toMatch(/^lucas-andrade-\d+$/);
    });

    it('em homologação, recusa e não muda nada', async () => {
      const { lucasId, strangerId } = await strangerHoldsSellerCode();

      try {
        await expect(
          seedSampleData({
            db,
            termsVersion: '2026-09',
            confidentialityVersion: '2026-12',
            appEnv: 'homolog',
            appUrl,
            crypto,
            now: new Date(),
          }),
        ).rejects.toThrow(/lucas-andrade.*não é de exemplo/);
        expect(await codeOf(strangerId)).toBe('lucas-andrade');
        expect(await codeOf(lucasId)).not.toBe('lucas-andrade');
      } finally {
        await db.referrer.delete({ where: { userId: strangerId } });
        await run();
      }
    });
  });

  describe('DoD da F3 (decisão 440(2)) - cobrança e repasse de exemplo', () => {
    const referrerOf = (email: string) =>
      db.referrer.findFirstOrThrow({
        where: { user: { email: `${email}@${SAMPLE_EMAIL_DOMAIN}` } },
      });
    const commissionOf = (slug: string) =>
      db.commission.findFirstOrThrow({
        where: { wedding: { slug } },
        orderBy: { installmentNumber: 'asc' },
        include: { payment: true, payout: true },
      });
    const partsOf = (slug: string) =>
      db.commission.findMany({
        where: { wedding: { slug } },
        orderBy: { installmentNumber: 'asc' },
      });

    it('Comissões RN01 a RN04 - cada pagamento aplicado tem a comissão do jeito do exemplo: paga, no repasse pedido, bloqueada pelo casamento, a liberar e bloqueada por autoindicação', async () => {
      await run();
      const juliana = await referrerOf('juliana.prado');

      const paid = await commissionOf('ana-e-marcos');
      expect(paid).toMatchObject({
        status: 'paid',
        ratePercent: juliana.ratePercent,
        paidAt: expect.any(Date),
        payment: { status: 'paid', installments: 2, cardLast4: '4821' },
        payout: { status: 'paid', paidByUserId: expect.any(String) },
      });
      // Decisão 524(1): em 2x, as duas partes somam a comissão e foram no repasse pago.
      const paidParts = await partsOf('ana-e-marcos');
      const sum = (key: 'amountCents' | 'baseAmountCents') =>
        paidParts.reduce((total, part) => total + part[key], 0);
      expect(paidParts.map((part) => part.payoutId)).toEqual([paid.payoutId, paid.payoutId]);
      expect(sum('baseAmountCents')).toBe(paid.payment.amountCents);
      expect(sum('amountCents')).toBe(
        Math.floor((paid.payment.amountCents * juliana.ratePercent + 50) / 100),
      );
      expect(paid.payout?.amountCents).toBe(sum('amountCents'));
      expect(await commissionOf('sofia-e-matheus')).toMatchObject({
        status: 'available',
        payout: { status: 'requested' },
      });
      // Em 6x, só a primeira parcela entrou: as outras partes aguardam, sem data passada.
      const sofia = await partsOf('sofia-e-matheus');
      expect(sofia.map(({ status }) => status)).toEqual([
        'available',
        ...Array.from({ length: 5 }, () => 'pending'),
      ]);
      for (const part of sofia.slice(1)) {
        expect(part).toMatchObject({ receivedAt: null, payoutId: null });
        expect(part.availableAt.getTime()).toBeGreaterThan(Date.now());
      }
      // O casamento de Paula e Diego é o bloqueado de exemplo (decisão 444).
      expect(await commissionOf('paula-e-diego')).toMatchObject({
        status: 'blocked',
        blockReason: 'wedding_blocked',
        payoutId: null,
      });
      const pending = await commissionOf('bianca-e-henrique');
      expect(pending).toMatchObject({ status: 'pending', payoutId: null });
      expect(pending.availableAt.getTime()).toBeGreaterThan(Date.now());
      expect(await commissionOf('natalia-e-vinicius')).toMatchObject({
        status: 'blocked',
        blockReason: 'self_referral',
      });
    });

    it('Publicar e pagar - o pagamento de exemplo é a publicação: pago no dia em que o site subiu e com o período até a data de saída do ar do casamento', async () => {
      await run();

      const payments = await db.payment.findMany({
        where: {
          wedding: sampleWeddings,
          idempotencyKey: { in: SAMPLE_PAYMENTS.map(({ idempotencyKey }) => idempotencyKey) },
        },
        include: { wedding: true },
      });
      expect(payments).toHaveLength(5);
      // A cortesia de Ana e Marcos estende a data depois do pagamento (decisão 444).
      const courtesy = await currentCourtesy();
      for (const payment of payments) {
        const end =
          payment.wedding.slug === 'ana-e-marcos'
            ? courtesy.previousEndDate
            : payment.wedding.endDate;
        expect(payment.periodEnd).toEqual(end);
        expect(payment.periodEnd).toEqual(
          payment.wedding.slug === 'ana-e-marcos' ? end : payment.wedding.paidThrough,
        );
        expect(payment.paidAt?.getTime()).toBe(payment.wedding.publishedAt?.getTime());
        expect(payment.periodEnd.getTime()).toBeGreaterThan(payment.periodStart.getTime());
      }
    });

    it('decisões 290 e 442 - rodar o seed 30 dias depois renova o pagamento e o ciclo de vida juntos: Sofia e Matheus segue em carência e a data do pagamento segue a do casamento', async () => {
      await run();
      const later = new Date(Date.now() + 30 * 24 * 3_600_000);

      try {
        await seedSampleData({
          db,
          termsVersion: '2026-09',
          confidentialityVersion: '2026-12',
          appEnv: 'test',
          appUrl,
          crypto,
          now: later,
        });

        const sofia = await db.wedding.findUniqueOrThrow({
          where: { slug: 'sofia-e-matheus' },
          include: { payments: true },
        });
        expect(sofia.status).toBe('grace');
        expect(sofia.graceUntil!.getTime()).toBeGreaterThan(later.getTime());
        expect(sofia.payments).toHaveLength(1);
        expect(sofia.payments[0]).toMatchObject({ periodEnd: sofia.endDate, status: 'paid' });
        expect(sofia.payments[0]?.paidAt?.getTime()).toBe(sofia.publishedAt?.getTime());
        expect(await db.payment.count({ where: { wedding: sampleWeddings } })).toBe(11);
        expect(await db.commission.count({ where: { wedding: sampleWeddings } })).toBe(20);
      } finally {
        await run();
      }
    });

    it('decisão 442 - Juliana trocou a chave Pix de exemplo: o seed volta, apaga a chave nova e regrava as de exemplo', async () => {
      await run();
      const juliana = await referrerOf('juliana.prado');
      await db.referrerPixKey.updateMany({
        where: { referrerId: juliana.id, status: 'active' },
        data: { status: 'canceled', canceledAt: new Date() },
      });
      await db.referrerPixKey.create({
        data: {
          referrerId: juliana.id,
          keyType: 'random',
          keyEncrypted: 'x',
          keyHash: 'trocada-por-alguem',
          keyMasked: 'x***',
          status: 'active',
          confirmedAt: new Date(),
          activeFrom: new Date(),
        },
      });

      await run();

      expect(await db.referrerPixKey.count({ where: { referrerId: juliana.id } })).toBe(1);
      expect(
        await db.referrerPixKey.count({ where: { referrerId: juliana.id, status: 'active' } }),
      ).toBe(1);
      expect(await db.payout.count({ where: { referrerId: juliana.id } })).toBe(3);
    });

    it('decisão 442 - Juliana pediu outro repasse com a chave de exemplo: o seed volta e deixa só os repasses de exemplo', async () => {
      await run();
      const juliana = await referrerOf('juliana.prado');
      const key = await db.referrerPixKey.findFirstOrThrow({
        where: { referrerId: juliana.id, status: 'active' },
      });
      await db.payout.create({
        data: {
          referrerId: juliana.id,
          amountCents: 5_000,
          status: 'paid',
          pixKeyId: key.id,
          pixKeyMasked: key.keyMasked,
          externalRef: 'usado-por-alguem',
          idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000f1',
          requestedAt: new Date(Date.now() - 3_600_000),
          paidAt: new Date(),
        },
      });

      await run();

      expect(await db.payout.count({ where: { referrerId: juliana.id } })).toBe(3);
      expect(await db.payout.count({ where: { externalRef: 'usado-por-alguem' } })).toBe(0);
    });

    it('decisão 442 - um ajuste de estorno numa comissão de exemplo: o seed volta e apaga o ajuste antes da comissão', async () => {
      await run();
      const juliana = await referrerOf('juliana.prado');
      const commission = await db.commission.findFirstOrThrow({
        where: { referrerId: juliana.id, status: 'paid' },
      });
      await db.commissionAdjustment.create({
        data: {
          referrerId: juliana.id,
          commissionId: commission.id,
          amountCents: -1_000,
          reason: 'chargeback',
          note: 'estorno lançado por alguém',
        },
      });

      await run();

      expect(
        await db.commissionAdjustment.count({ where: { note: 'estorno lançado por alguém' } }),
      ).toBe(0);
      expect(await db.commission.count({ where: { wedding: sampleWeddings } })).toBe(20);
    });

    it('decisão 444 - as situações da cobrança: pagamento no prazo de desistir, extensão, reembolso pedido e concluído, contestação, casamento bloqueado, cortesia, repasse retido e recusado, suporte e o alerta dele', async () => {
      await run();
      const day = 24 * 3_600_000;
      const payment = (slug: string, kind: 'publication' | 'extension' = 'publication') =>
        db.payment.findFirstOrThrow({
          where: { wedding: { slug }, kind },
          include: { wedding: true, commissions: { orderBy: { installmentNumber: 'asc' } } },
        });

      const window = await payment('mariana-e-lucas');
      expect(window.status).toBe('paid');
      expect(Date.now() - window.paidAt!.getTime()).toBeLessThan(7 * day);

      const extension = await payment('bruna-e-thiago', 'extension');
      expect(extension).toMatchObject({ status: 'paid', monthsCovered: 3 });
      expect(extension.previousEndDate).not.toBeNull();
      expect(extension.periodStart).toEqual(extension.previousEndDate);
      expect(extension.wedding.endDate).toEqual(extension.periodEnd);
      expect(extension.wedding.paidThrough).toEqual(extension.periodEnd);

      const disputed = await payment('larissa-e-pedro');
      expect(disputed).toMatchObject({
        status: 'disputed',
        disputedAt: expect.any(Date),
        disputeDeadline: expect.any(Date),
        commissions: Array.from({ length: disputed.installments }, (): unknown =>
          expect.objectContaining({ status: 'held' }),
        ),
      });
      expect(disputed.disputeDeadline!.getTime()).toBeGreaterThan(Date.now());
      expect(
        await db.alert.count({
          where: { type: 'payment_disputed', entityId: disputed.id, status: 'open' },
        }),
      ).toBe(1);

      expect(await payment('beatriz-e-henrique')).toMatchObject({
        status: 'refunded',
        refundOrigin: 'couple',
        refundedAt: expect.any(Date),
        commissions: [
          expect.objectContaining({ status: 'reversed', reversedAt: expect.any(Date) }),
        ],
      });
      expect(await payment('gabriela-e-rafael')).toMatchObject({
        status: 'refund_requested',
        refundRequestedAt: expect.any(Date),
        refundedAt: null,
        installments: 2,
        commissions: [
          expect.objectContaining({ status: 'held' }),
          expect.objectContaining({ status: 'held' }),
        ],
      });

      const blocked = await db.wedding.findUniqueOrThrow({ where: { slug: 'paula-e-diego' } });
      expect(blocked.blockedAt).not.toBeNull();
      expect(blocked.blockedByUserId).not.toBeNull();

      const courtesy = await currentCourtesy();
      expect(courtesy.periodStart).toEqual(courtesy.previousEndDate);

      const lucas = await referrerOf('lucas.andrade');
      const juliana = await referrerOf('juliana.prado');
      expect(
        await db.payout.findFirstOrThrow({
          where: { referrerId: lucas.id },
          include: { commissions: true },
        }),
      ).toMatchObject({
        status: 'held',
        holdReason: 'dispute',
        commissions: [expect.objectContaining({ id: disputed.commissions[0].id })],
      });
      expect(
        await db.payout.findFirstOrThrow({ where: { referrerId: juliana.id, status: 'rejected' } }),
      ).toMatchObject({ rejectedAt: expect.any(Date), rejectReason: expect.any(String) });

      const support = await db.user.findUniqueOrThrow({
        where: { email: `sergio.matos@${SAMPLE_EMAIL_DOMAIN}` },
      });
      expect(support.platformRole).toBe('support');
      const abuse = await db.alert.findFirstOrThrow({
        where: { type: 'login_abuse', entityId: SAMPLE_SUPPORT_ALERT.entityId },
      });
      expect(
        await db.applicationLog.count({
          where: { action: 'login.code_failed', entityId: abuse.entityId },
        }),
      ).toBeGreaterThan(10);
    });

    it('decisão 442 - as situações seguem o dia: 60 dias depois o site sobe no dia do pagamento, a cortesia parte da data do pagamento e o recusado leva o saldo de então', async () => {
      await run();
      const later = new Date(Date.now() + 60 * 24 * 3_600_000);
      try {
        await seedSampleData({
          db,
          termsVersion: '2026-09',
          confidentialityVersion: '2026-12',
          appEnv: 'test',
          appUrl,
          crypto,
          now: later,
        });
        for (const slug of ['mariana-e-lucas', 'bruna-e-thiago', 'larissa-e-pedro']) {
          const wedding = await db.wedding.findUniqueOrThrow({
            where: { slug },
            include: { payments: { where: { kind: 'publication' } } },
          });
          expect(wedding.publishedAt?.getTime()).toBe(wedding.payments[0]?.paidAt?.getTime());
        }
        const ana = await db.wedding.findUniqueOrThrow({
          where: { slug: 'ana-e-marcos' },
          include: { payments: true, courtesyExtensions: { orderBy: { createdAt: 'desc' } } },
        });
        expect(ana.courtesyExtensions[0]?.previousEndDate).toEqual(ana.payments[0]?.periodEnd);
        expect(ana.endDate).toEqual(ana.courtesyExtensions[0]?.newEndDate);

        const juliana = await referrerOf('juliana.prado');
        const rejected = await db.payout.findFirstOrThrow({
          where: { referrerId: juliana.id, status: 'rejected' },
        });
        const balance = await db.commission.findMany({
          where: {
            wedding: { slug: { in: ['sofia-e-matheus', 'paula-e-diego'] } },
            installmentNumber: 1,
          },
        });
        // As duas primeiras partes não chegam ao mínimo: o pedido de exemplo fica nele.
        expect(rejected.amountCents).toBe(
          Math.max(
            5000,
            balance.reduce((sum, row) => sum + row.amountCents, 0),
          ),
        );
        for (const row of balance)
          expect(row.availableAt.getTime()).toBeLessThan(rejected.requestedAt.getTime());
      } finally {
        await run();
      }
    });

    it('Repasse RN04 - os dois pedidos de Juliana ficam a 30 dias ou mais um do outro, e o aberto vem depois de a comissão do pago liberar', async () => {
      await run();
      const juliana = await referrerOf('juliana.prado');

      const [paid, open] = await Promise.all([
        db.payout.findFirstOrThrow({
          where: { referrerId: juliana.id, status: 'paid' },
          include: { commissions: true },
        }),
        db.payout.findFirstOrThrow({ where: { referrerId: juliana.id, status: 'requested' } }),
      ]);
      expect(open.requestedAt.getTime() - paid.requestedAt.getTime()).toBeGreaterThanOrEqual(
        30 * 24 * 3_600_000,
      );
      for (const commission of paid.commissions)
        expect(commission.availableAt.getTime()).toBeLessThanOrEqual(paid.requestedAt.getTime());
    });

    it('decisão 244(5) - o alerta de trocas de Lucas bate com as chaves: 3 trocas confirmadas em 24 h, cada uma valendo 48 h depois, com a chave antiga ainda ativa', async () => {
      await run();
      const lucas = await referrerOf('lucas.andrade');

      const keys = await db.referrerPixKey.findMany({ where: { referrerId: lucas.id } });
      const changes = keys.filter(
        ({ confirmedAt, activeFrom }) =>
          confirmedAt && activeFrom && activeFrom.getTime() > confirmedAt.getTime(),
      );
      const confirmedTimes = changes.map(({ confirmedAt }) => confirmedAt?.getTime() ?? 0);
      expect(changes).toHaveLength(3);
      expect(Math.max(...confirmedTimes) - Math.min(...confirmedTimes)).toBeLessThan(
        24 * 3_600_000,
      );
      expect(keys.filter(({ status }) => status === 'active')).toHaveLength(1);
      expect(keys.filter(({ status }) => status === 'pending_activation')).toHaveLength(1);
      const alert = await db.alert.findFirstOrThrow({
        where: { type: 'pix_key_churn', entityId: lucas.id },
      });
      expect(alert.data).toEqual({ changes: changes.length });
    });

    it('B10-7 - o ajuste manual de exemplo passa de R$ 500, que é quando a API abre o alerta', async () => {
      await run();

      // O exemplo tem outro ajuste manual, pequeno: o que completa o mínimo do repasse.
      const juliana = await referrerOf('juliana.prado');
      const adjustment = await db.commissionAdjustment.findFirstOrThrow({
        where: { referrerId: juliana.id, reason: 'manual' },
      });
      expect(adjustment.amountCents).toBeGreaterThan(50_000);
    });

    it('Repasse RN02 e RN03 - o CPF e a chave Pix de exemplo voltam ao decifrar, e só a máscara é de leitura', async () => {
      await run();
      const juliana = await referrerOf('juliana.prado');

      expect(juliana).toMatchObject({ taxIdType: 'cpf', taxIdHashVersion: 1 });
      expect(
        await crypto.cipher.decrypt({
          ciphertext: juliana.taxIdEncrypted ?? '',
          context: { table: 'referrers', column: 'tax_id_encrypted' },
        }),
      ).toBe('73194620525');
      expect(juliana.taxIdHash).toBe(crypto.taxIdHasher.digest({ taxId: '73194620525' }).hash);
      const key = await db.referrerPixKey.findFirstOrThrow({
        where: { referrerId: juliana.id, status: 'active' },
      });
      expect(key.keyMasked).toBe('jul***@exemplo.kore.local');
      expect(
        await crypto.cipher.decrypt({
          ciphertext: key.keyEncrypted,
          context: { table: 'referrer_pix_keys', column: 'key_encrypted' },
        }),
      ).toBe('juliana.prado@exemplo.kore.local');
    });

    it('Repasse RN04 - o repasse pedido soma a comissão e o ajuste do Admin, e os dois alertas de exemplo estão abertos', async () => {
      await run();
      const juliana = await referrerOf('juliana.prado');
      const lucas = await referrerOf('lucas.andrade');

      const open = await db.payout.findFirstOrThrow({
        where: { referrerId: juliana.id, status: 'requested' },
        include: { commissions: true, adjustments: true },
      });
      expect(open.amountCents).toBe(
        open.commissions.reduce((sum, { amountCents }) => sum + amountCents, 0) +
          open.adjustments.reduce((sum, { amountCents }) => sum + amountCents, 0),
      );
      expect(open.amountCents).toBeGreaterThanOrEqual(5_000);
      expect(open.pixKeyMasked).toBe('jul***@exemplo.kore.local');
      const alerts = await db.alert.findMany({
        where: { entityId: { in: [lucas.id, open.adjustments[0]?.id ?? ''] } },
      });
      expect(alerts.map(({ type, status }) => `${type}:${status}`).sort()).toEqual([
        'manual_adjustment:open',
        'pix_key_churn:open',
      ]);
    });

    it('RLS - Juliana lê pela API o repasse pago e o pedido, e as comissões dela, e nunca a chave inteira', async () => {
      await run();
      const juliana = await db.user.findUniqueOrThrow({
        where: { email: `juliana.prado@${SAMPLE_EMAIL_DOMAIN}` },
      });
      const cookie = await openSession({ app, userId: juliana.id });

      const payouts = await request(app.getHttpServer())
        .get('/v1/me/referrer/payouts')
        .set('Cookie', cookie)
        .expect(200);
      expect(JSON.stringify(payouts.body)).not.toContain('juliana.prado@');
      expect(JSON.stringify(payouts.body)).toContain('jul***@exemplo.kore.local');
      const commissions = await request(app.getHttpServer())
        .get('/v1/me/referrer/commissions')
        .set('Cookie', cookie)
        .expect(200);
      expect(JSON.stringify(commissions.body)).toContain('Ana & Marcos');
    });
  });

  it('sem KMS no ambiente (crypto nulo), o seed grava o resto e pula a cobrança e o repasse de exemplo, sem tocar no que já existe', async () => {
    await run();
    // Só o que é do exemplo: outro arquivo grava no mesmo banco enquanto este roda.
    const weddingIds = (
      await db.wedding.findMany({ where: sampleWeddings, select: { id: true } })
    ).map(({ id }) => id);
    const alerts = {
      OR: [
        { weddingId: { in: weddingIds } },
        { entityId: { in: [...(await sampleAlertEntityIds()), SAMPLE_SUPPORT_ALERT.entityId] } },
      ],
    };
    const counts = () =>
      Promise.all([
        db.payment.count({ where: { wedding: sampleWeddings } }),
        db.commission.count({ where: { wedding: sampleWeddings } }),
        db.payout.count({ where: { referrer: sampleReferrers } }),
        db.alert.count({ where: alerts }),
      ]);
    const before = await counts();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      await seedSampleData({
        db,
        termsVersion: '2026-09',
        confidentialityVersion: '2026-12',
        appEnv: 'test',
        appUrl,
        crypto: null,
        now: new Date(),
      });

      expect(await counts()).toEqual(before);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('O seed só cifra com o KMS local'));
    } finally {
      warn.mockRestore();
    }
  });

  /** Roda numa transação que não grava. */
  async function rolledBack(work: (tx: Prisma.TransactionClient) => Promise<void>) {
    const rollback = new Error('rollback');
    await expect(
      db.$transaction(async (tx) => {
        await work(tx);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  }

  it('Conta (DoD) - a fila do Admin tem a exclusão nos 7 dias, a que espera trava e a concluída, e há uma troca de e-mail com o Cancelar valendo; rodar de novo não muda', async () => {
    const { scheduled, waitingHold, completed, emailChange } = SAMPLE_ACCOUNT_CASES;
    const ids: string[] = [scheduled.id, waitingHold.id, completed.id];
    const links = await run();
    // O pedido de cada um é o mais novo: outros e2e do mesmo banco podem ter concluído um antes.
    const snapshot = async () => {
      const requests = await db.accountDeletionRequest.findMany({
        where: { userId: { in: ids } },
        orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, userId: true, status: true, holdKind: true, answeredAt: true },
      });
      return {
        requests: ids.map((id) => requests.filter(({ userId }) => userId === id).at(-1)),
        total: requests.length,
        changes: await db.emailChange.count({ where: { userId: emailChange.id } }),
      };
    };
    const before = await snapshot();
    await run();

    expect(await snapshot()).toEqual(before);
    expect(before.requests).toEqual([
      expect.objectContaining({ status: 'scheduled' }),
      expect.objectContaining({ status: 'waiting_lock', holdKind: 'wedding_blocked' }),
      expect.objectContaining({ status: 'completed' }),
    ]);
    for (const request of before.requests) expect(request?.answeredAt).toBeInstanceOf(Date);
    expect(await db.user.findUniqueOrThrow({ where: { id: completed.id } })).toMatchObject({
      status: 'deleted',
      name: null,
      email: null,
    });

    // Conta RN19: respondidos, o alerta do prazo de 15 dias não abre para eles, nem depois.
    const requestIds = before.requests.map((item) => item?.id ?? '');
    await rolledBack(async (tx) => {
      await tx.$queryRaw`
        SELECT alert_data_subject_deadlines(${new Date(Date.now() + 30 * 86_400_000)}::timestamptz)`;
      expect(
        await tx.alert.count({
          where: { type: 'data_subject_deadline', entityId: { in: requestIds } },
        }),
      ).toBe(0);
    });

    // A mais nova: os casos que rodam o seed dias depois deixam trocas à frente.
    const change = await db.emailChange.findFirstOrThrow({
      where: { userId: emailChange.id, canceledAt: null, cancelExpiresAt: { gt: new Date() } },
      orderBy: { cancelExpiresAt: 'desc' },
    });
    expect(links.find(({ key }) => key === 'email-change-cancel')?.url).toContain(
      '/cancelar-troca-email#t=seed-email-change-cancel-',
    );
    expect(await db.user.findUniqueOrThrow({ where: { id: emailChange.id } })).toMatchObject({
      email: change.newEmail,
    });

    const { cookie } = await staffUser({ app, role: 'admin' });
    const states = new Map<string, string>();
    let cursor: string | null = null;
    do {
      const { body } = await request(app.getHttpServer())
        .get('/v1/admin/data-subject-requests')
        .query(cursor ? { cursor } : {})
        .set('Cookie', cookie)
        .expect(200);
      const page = body as {
        items: { id: string; state: string }[];
        nextCursor: string | null;
      };
      for (const { id, state } of page.items) states.set(id, state);
      cursor = page.nextCursor;
    } while (cursor && !requestIds.every((id) => states.has(id)));
    expect(requestIds.map((id) => states.get(id))).toEqual([
      'cooling_off',
      'waiting_hold',
      'completed',
    ]);
  });

  it('Conta RN04 - vencido o Cancelar, o seed troca o e-mail de volta e o link é outro', async () => {
    await run();
    const { emailChange } = SAMPLE_ACCOUNT_CASES;
    const where = { userId: emailChange.id };
    const changes = await db.emailChange.findMany({
      where,
      orderBy: { cancelExpiresAt: 'desc' },
    });
    const admin = await db.user.findUniqueOrThrow({
      where: { email: `renata.lima@${SAMPLE_EMAIL_DOMAIN}` },
    });

    // Só os casos da conta, e desfeito: o seed inteiro no futuro mudaria a cobrança de exemplo.
    await rolledBack(async (tx) => {
      const [link] = await upsertAccountCases({
        tx,
        adminUserId: admin.id,
        appUrl,
        fixedTokens: true,
        now: new Date((changes[0]?.cancelExpiresAt.getTime() ?? 0) + 60_000),
      });
      expect(link?.url).toContain(`seed-email-change-cancel-${changes.length + 1}`);
      expect(await tx.emailChange.count({ where })).toBe(changes.length + 1);
    });
  });

  it('decisão 181 - recusa produção', async () => {
    await expect(
      seedSampleData({
        db,
        termsVersion: '2026-09',
        confidentialityVersion: '2026-12',
        appEnv: 'production',
        appUrl,
        crypto,
        now: new Date(),
      }),
    ).rejects.toThrow(/production/);
  });
});
