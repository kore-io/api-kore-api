import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { SAMPLE_EMAIL_DOMAIN } from '@/cli/seed/sample-data';
import { seedSampleData, type SeedPixKeyTools } from '@/cli/seed/seed-sample-data';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { PIX_KEY_HASHER, type PixKeyHasher } from '@/shared/crypto/application/pix-key-hasher.port';
import { parseBrCode } from '@/shared/kernel/pix/br-code';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { openSession } from '../support/harness/sessions';

const SAMPLE_SLUGS = ['ana-e-marcos', 'juliana-e-tiago', 'bianca-e-henrique', 'fernanda-e-joao'];

/** pnpm db:seed (decisão 181), no banco de teste: idempotente e pronto para o E2E do app. */
describe('Dados de exemplo do Kore (seed da Fase 0; banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  const appUrl = 'http://localhost:5173';

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  // A mesma cifra e o mesmo hash da API, para a chave de exemplo abrir como a de verdade.
  const pixKeyTools = (): SeedPixKeyTools => ({
    encrypt: ({ plaintext, weddingId }) =>
      app.get<FieldCipher>(FIELD_CIPHER).encrypt({
        plaintext,
        context: { table: 'pix_keys', column: 'key_encrypted', weddingId },
      }),
    hash: ({ type, key }) => app.get<PixKeyHasher>(PIX_KEY_HASHER).digest({ type, key }),
  });
  const run = () =>
    seedSampleData({
      db,
      termsVersion: '2026-09',
      appEnv: 'test',
      appUrl,
      now: new Date(),
      pixKeyTools: pixKeyTools(),
    });
  const sampleWeddings = { createdBy: { email: { endsWith: `@${SAMPLE_EMAIL_DOMAIN}` } } };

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
    expect(before.weddings).toBe(14);
    expect(before.pendingInvitations).toBe(5);
    expect(before.plannerTemplates).toBe(4);
    expect(first.every(({ url }) => url.startsWith(`${appUrl}/convite/seed-`))).toBe(true);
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
      confirmed: 6,
      declined: 1,
      adultsConfirmed: 5,
      childrenConfirmed: 1,
    });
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

    it('Ana e Marcos ganham a seção ligada, a chave ativa, os 3 presentes (a Cafeteira encerrada), o fondue na lixeira e os 23 informados; rodar de novo deixa o mesmo estado', async () => {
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
      expect(before).toEqual({ sections: 1, keys: 1, gifts: 4, declared: 23 });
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
        22,
      );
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
        appEnv: 'test',
        appUrl,
        now: new Date(),
        pixKeyTools: null,
      });
      expect(await counts(wedding.id)).toEqual({ sections: 1, keys: 1, gifts: 4, declared: 23 });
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
      seedSampleData({ db, termsVersion: '2026-09', appEnv: 'homolog', appUrl, now: new Date() });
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
            appEnv: 'homolog',
            appUrl,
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

  it('decisão 181 - recusa produção', async () => {
    await expect(
      seedSampleData({
        db,
        termsVersion: '2026-09',
        appEnv: 'production',
        appUrl,
        now: new Date(),
      }),
    ).rejects.toThrow(/production/);
  });
});
