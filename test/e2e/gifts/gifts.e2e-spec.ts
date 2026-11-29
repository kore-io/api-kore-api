import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { CleanSiteImages } from '@/modules/site/application/images/clean-site-images.use-case';
import {
  SITE_IMAGE_CLEANUP,
  type SiteImageCleanup,
} from '@/modules/site/application/ports/site-image-cleanup.port';
import { siteImageKeys } from '@/modules/site/domain/site-image';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const SITE_ORIGIN = process.env.SITE_URL ?? 'http://localhost:5174';
const HOUR = 60 * 60_000;

interface Gift {
  id: string;
  kind: string;
  title: string;
  description: string | null;
  image: { id: string; url: string } | null;
  amountCents: number | null;
  suggestedAmountsCents: number[] | null;
  position: number;
  closedAt: string | null;
  hasDeclarations: boolean;
}

/**
 * A lista de presentes (Lista de presentes RN01 a RN09; Imagens do site RN07 e
 * RN08; Seções RN01; decisões 375, 379 e 380).
 */
describe('Lista de presentes (banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;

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
  const base = (weddingId: string) => `/v1/weddings/${weddingId}/gifts`;

  async function couple() {
    const ana = await signedInUser({ app });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    return { weddingId, ana, juliana };
  }

  const send = (method: 'post' | 'patch' | 'put', url: string, cookie: string, body: object = {}) =>
    http()[method](url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  const list = (cookie: string, weddingId: string) =>
    http().get(base(weddingId)).set('Cookie', cookie);
  const listed = async (cookie: string, weddingId: string) =>
    (await list(cookie, weddingId).expect(200)).body as {
      data: Gift[];
      count: number;
      limit: number;
    };

  const item = (title = 'Jogo de panelas', extra: object = {}) => ({
    kind: 'item',
    title,
    amountCents: 45_000,
    ...extra,
  });
  const fund = (title = 'Lua de mel em Lisboa', extra: object = {}) => ({
    kind: 'fund',
    title,
    suggestedAmountsCents: [10_000],
    ...extra,
  });
  async function create(cookie: string, weddingId: string, body: object): Promise<Gift> {
    return (await send('post', base(weddingId), cookie, body).expect(201)).body as Gift;
  }

  /** Um presente informado direto no banco: a rota do convidado é do PR 6a. */
  async function declare(
    weddingId: string,
    gift: Gift,
    state: { hiddenAt?: Date; withdrawnAt?: Date } = {},
  ) {
    return db.declaredGift.create({
      data: {
        weddingId,
        giftId: gift.id,
        giftTitle: gift.title,
        amountCents: gift.amountCents ?? 10_000,
        idempotencyKey: randomUUID(),
        requestHash: 'hash',
        ...state,
      },
    });
  }

  /** Uma imagem pronta e fora de uso há `unusedHours`, como a enviada e ainda não salva. */
  async function readyImage(weddingId: string, unusedHours = 25): Promise<string> {
    const id = uuidV7();
    const keyToken = randomBytes(16).toString('hex');
    const keys = siteImageKeys({ keyToken });
    const at = new Date(Date.now() - unusedHours * HOUR);
    await db.siteImage.create({
      data: {
        id,
        keyToken,
        weddingId,
        status: 'ready',
        storageKey: keys.display,
        thumbKey: keys.thumb,
        ogKey: keys.og,
        sizeBytes: 3,
        width: 10,
        height: 10,
        readyAt: at,
        unusedSince: at,
      },
    });
    return id;
  }
  const unusedSince = async (id: string) =>
    (await db.siteImage.findUniqueOrThrow({ where: { id } })).unusedSince;

  /** A limpeza diária de imagens, só neste casamento, 30 dias à frente. */
  async function cleanNow(weddingId: string) {
    const cleanup = worker.get<SiteImageCleanup>(SITE_IMAGE_CLEANUP);
    const candidates = cleanup.weddingsWithCandidates.bind(cleanup);
    jest
      .spyOn(cleanup, 'weddingsWithCandidates')
      .mockImplementationOnce(async (args) =>
        (await candidates(args)).filter((candidate) => candidate === weddingId),
      );
    await worker.get(CleanSiteImages).execute({ now: new Date(Date.now() + 30 * 24 * HOUR) });
  }

  describe('O presente (RN01)', () => {
    it('RN01 e RN05 - o item entra no fim da lista; a cota guarda as sugestões em ordem', async () => {
      const { weddingId, ana } = await couple();

      const pots = await create(ana.cookie, weddingId, item());
      const trip = await create(
        ana.cookie,
        weddingId,
        fund('Lua de mel em Lisboa', { suggestedAmountsCents: [50_000, 10_000, 20_000] }),
      );

      expect(pots).toMatchObject({
        kind: 'item',
        amountCents: 45_000,
        suggestedAmountsCents: null,
        description: null,
        image: null,
        closedAt: null,
        hasDeclarations: false,
      });
      expect(trip).toMatchObject({
        amountCents: null,
        suggestedAmountsCents: [10_000, 20_000, 50_000],
      });
      const all = await listed(ana.cookie, weddingId);
      expect(all).toMatchObject({ count: 2, limit: 100 });
      expect(all.data.map((gift) => gift.id)).toEqual([pots.id, trip.id]);
      expect(trip.position).toBeGreaterThan(pots.position);
    });

    it.each([
      [
        'cota sem valor sugerido',
        fund('Cota', { suggestedAmountsCents: [] }),
        'suggestedAmountsCents',
        'ARRAY_MIN_SIZE',
      ],
      [
        'cota com valor repetido',
        fund('Cota', { suggestedAmountsCents: [10_000, 10_000] }),
        'suggestedAmountsCents',
        'ARRAY_UNIQUE',
      ],
      [
        'cota com 5 valores',
        fund('Cota', { suggestedAmountsCents: [100, 200, 300, 400, 500] }),
        'suggestedAmountsCents',
        'ARRAY_MAX_SIZE',
      ],
      [
        'sugestão abaixo de R$ 1',
        fund('Cota', { suggestedAmountsCents: [99] }),
        'suggestedAmountsCents',
        'MIN',
      ],
      ['item de R$ 20.000,01', item('Item', { amountCents: 2_000_001 }), 'amountCents', 'MAX'],
      ['item abaixo de R$ 1', item('Item', { amountCents: 99 }), 'amountCents', 'MIN'],
      ['item sem valor', { kind: 'item', title: 'Item' }, 'amountCents', 'IS_NOT_EMPTY'],
      [
        'item com sugestões',
        item('Item', { suggestedAmountsCents: [100] }),
        'suggestedAmountsCents',
        'IS_EMPTY',
      ],
      ['título em branco', item('   '), 'title', 'IS_NOT_EMPTY'],
      ['título com 81 caracteres', item('a'.repeat(81)), 'title', 'MAX_LENGTH'],
      [
        'descrição com 501',
        item('Item', { description: 'a'.repeat(501) }),
        'description',
        'MAX_LENGTH',
      ],
    ])('RN01 - %s: 400 no campo, e nada é gravado', async (_, body, path, code) => {
      const { weddingId, ana } = await couple();

      const refused = await send('post', base(weddingId), ana.cookie, body).expect(400);

      expect(refused.body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ path, code })]),
      );
      expect(await db.gift.count({ where: { weddingId } })).toBe(0);
    });

    it('RN01 - R$ 1 e R$ 20.000 passam; o texto é puro, sem caracteres de controle', async () => {
      const { weddingId, ana } = await couple();

      await create(ana.cookie, weddingId, item('Mínimo', { amountCents: 100 }));
      const max = await create(
        ana.cookie,
        weddingId,
        item(`  Máximo${String.fromCharCode(0)} <b>  `, {
          amountCents: 2_000_000,
          description: '   ',
        }),
      );

      expect(max).toMatchObject({ title: 'Máximo <b>', description: null });
      // O título é de uma linha; a descrição guarda as quebras.
      const lines = await create(
        ana.cookie,
        weddingId,
        item('Jogo\nde\tpanelas', { description: 'Inox\n5 peças' }),
      );
      expect(lines).toMatchObject({ title: 'Jogo de panelas', description: 'Inox\n5 peças' });
    });

    it('RN01 - o item vira cota sem mudar o informado; a volta pede o valor', async () => {
      const { weddingId, ana } = await couple();
      const pots = await create(ana.cookie, weddingId, item());
      const declared = await declare(weddingId, pots);
      const url = `${base(weddingId)}/${pots.id}`;

      const asFund = await send('patch', url, ana.cookie, {
        kind: 'fund',
        suggestedAmountsCents: [10_000],
      }).expect(200);
      const refused = await send('patch', url, ana.cookie, { kind: 'item' }).expect(400);
      const back = await send('patch', url, ana.cookie, {
        kind: 'item',
        amountCents: 30_000,
      }).expect(200);

      expect(asFund.body).toMatchObject({
        kind: 'fund',
        title: 'Jogo de panelas',
        amountCents: null,
        suggestedAmountsCents: [10_000],
        hasDeclarations: true,
      });
      expect(refused.body.errors).toEqual([
        expect.objectContaining({ path: 'amountCents', code: 'IS_NOT_EMPTY' }),
      ]);
      expect(back.body).toMatchObject({ amountCents: 30_000, suggestedAmountsCents: null });
      const stored = await db.declaredGift.findUniqueOrThrow({ where: { id: declared.id } });
      expect(stored).toMatchObject({ amountCents: 45_000, giftTitle: 'Jogo de panelas' });
    });

    it('RN01 - a edição muda só o que vem; título nulo é recusado; presente de outro casamento, 404', async () => {
      const { weddingId, ana } = await couple();
      const other = await couple();
      const pots = await create(ana.cookie, weddingId, item('Panelas', { description: 'Inox' }));
      const url = `${base(weddingId)}/${pots.id}`;

      const renamed = await send('patch', url, ana.cookie, { title: 'Jogo' }).expect(200);
      const cleared = await send('patch', url, ana.cookie, { description: null }).expect(200);
      await send('patch', url, ana.cookie, { title: null }).expect(400);
      await send('patch', url, ana.cookie, { kind: null }).expect(400);

      expect(renamed.body).toMatchObject({ title: 'Jogo', description: 'Inox' });
      expect(cleared.body).toMatchObject({ title: 'Jogo', description: null, amountCents: 45_000 });
      for (const target of [`${base(other.weddingId)}/${pots.id}`, `${base(weddingId)}/abc`]) {
        const cookie = target.includes(other.weddingId) ? other.ana.cookie : ana.cookie;
        const missing = await send('patch', target, cookie, { title: 'X' }).expect(404);
        expect(missing.body.error).toBe('GIFT_NOT_FOUND');
      }
    });
  });

  describe('Limite, ordem e encerrados (RN03 a RN06)', () => {
    const seed = (weddingId: string, count: number, closed = 0) =>
      db.gift.createMany({
        data: Array.from({ length: count }, (_, index) => ({
          weddingId,
          kind: 'item' as const,
          title: `Presente ${index}`,
          amountCents: 1000,
          position: index + 1,
          closedAt: index < closed ? new Date() : null,
        })),
      });

    it('RN03 - 100 fora da lixeira, com encerrados: GIFT_LIMIT_REACHED; a lixeira não conta', async () => {
      const { weddingId, ana } = await couple();
      await seed(weddingId, 100, 3);

      const refused = await send('post', base(weddingId), ana.cookie, item()).expect(409);
      expect(refused.body.error).toBe('GIFT_LIMIT_REACHED');

      const [first] = await db.gift.findMany({ where: { weddingId }, take: 1 });
      await db.gift.update({ where: { id: first.id }, data: { deletedAt: new Date() } });
      await create(ana.cookie, weddingId, item());
      expect((await listed(ana.cookie, weddingId)).count).toBe(100);
    });

    it('RN03 - duas pessoas criam o 100º juntas: só uma passa', async () => {
      const { weddingId, ana, juliana } = await couple();
      await seed(weddingId, 99);

      const statuses = (
        await Promise.all([
          send('post', base(weddingId), ana.cookie, item('Um')),
          send('post', base(weddingId), juliana.cookie, item('Outro')),
        ])
      ).map((response) => response.status);

      expect(statuses.sort()).toEqual([201, 409]);
    });

    it('RN04 a RN06 - a cerimonialista cria, encerra, reabre e move; o encerrado não entra na troca e volta à posição', async () => {
      const { weddingId, juliana } = await couple();
      const pots = await create(juliana.cookie, weddingId, item('Jogo de panelas'));
      const coffee = await create(juliana.cookie, weddingId, item('Cafeteira'));
      const trip = await create(juliana.cookie, weddingId, fund());
      const url = (gift: Gift, action: string) => `${base(weddingId)}/${gift.id}/${action}`;

      const closed = await send('post', url(coffee, 'close'), juliana.cookie).expect(200);
      const again = await send('post', url(coffee, 'close'), juliana.cookie).expect(200);
      // Encerrar de novo não muda a data.
      expect(again.body.closedAt).toBe(closed.body.closedAt);
      const moved = await send('post', url(pots, 'move'), juliana.cookie, {
        direction: 'down',
      }).expect(200);
      const first = await send('post', url(trip, 'move'), juliana.cookie, {
        direction: 'up',
      }).expect(200);
      const reopened = await send('post', url(coffee, 'reopen'), juliana.cookie).expect(200);

      expect(closed.body.closedAt).toEqual(expect.any(String));
      const titles = (body: { data: Gift[] }) => body.data.map((gift) => gift.title);
      expect(titles(moved.body)).toEqual([trip.title, coffee.title, pots.title]);
      // No primeiro da lista, nada muda.
      expect(titles(first.body)).toEqual(titles(moved.body));
      expect(reopened.body).toMatchObject({ closedAt: null, position: coffee.position });
      await send('post', url(pots, 'move'), juliana.cookie, { direction: 'left' }).expect(400);
    });

    it('RN07 - "com informados" conta o oculto e não conta o desfeito', async () => {
      const { weddingId, ana } = await couple();
      const hidden = await create(ana.cookie, weddingId, item('Com oculto'));
      const undone = await create(ana.cookie, weddingId, item('Com desfeito'));
      await declare(weddingId, hidden, { hiddenAt: new Date() });
      await declare(weddingId, undone, { withdrawnAt: new Date() });

      const { data } = await listed(ana.cookie, weddingId);

      expect(data.map((gift) => gift.hasDeclarations)).toEqual([true, false]);
    });
  });

  describe('Fotos (RN02; Imagens do site RN08)', () => {
    it('RN02 - a foto do presente fica em uso; salvar outra seção e a limpeza diária não a apagam, nem a de quem está na lixeira', async () => {
      const { weddingId, ana } = await couple();
      const [shown, trashed, replaced] = [
        await readyImage(weddingId),
        await readyImage(weddingId),
        await readyImage(weddingId),
      ];
      const pots = await create(ana.cookie, weddingId, item('Panelas', { imageId: shown }));
      const coffee = await create(ana.cookie, weddingId, item('Cafeteira', { imageId: trashed }));
      expect(pots.image).toMatchObject({ id: shown, url: expect.any(String) });
      await db.gift.update({ where: { id: coffee.id }, data: { deletedAt: new Date() } });

      await send('put', `/v1/weddings/${weddingId}/site/sections/faq`, ana.cookie, {
        title: 'Perguntas frequentes',
        enabled: false,
        content: { items: [] },
      }).expect(200);
      await cleanNow(weddingId);

      for (const id of [shown, trashed]) expect(await unusedSince(id)).toBeNull();
      // A que ninguém usa saiu na mesma rodada.
      expect(await db.siteImage.count({ where: { id: replaced } })).toBe(0);
    });

    it('RN02 - o presente criado já com a foto a põe em uso: a limpeza diária não a apaga', async () => {
      const { weddingId, ana } = await couple();
      const image = await readyImage(weddingId);
      await create(ana.cookie, weddingId, item('Panelas', { imageId: image }));

      await cleanNow(weddingId);

      expect(await unusedSince(image)).toBeNull();
    });

    it('RN05 - o presente novo vai depois de todos, também dos que estão na lixeira', async () => {
      const { weddingId, ana } = await couple();
      await create(ana.cookie, weddingId, item('Um'));
      const trashed = await create(ana.cookie, weddingId, item('Dois'));
      await db.gift.update({ where: { id: trashed.id }, data: { deletedAt: new Date() } });

      const next = await create(ana.cookie, weddingId, item('Três'));

      expect(next.position).toBeGreaterThan(trashed.position);
    });

    it('RN02 - trocar e remover a foto solta a anterior; foto de outro casamento ou ainda não pronta, IMAGE_NOT_FOUND', async () => {
      const { weddingId, ana } = await couple();
      const other = await couple();
      const [before, after] = [await readyImage(weddingId), await readyImage(weddingId)];
      const pots = await create(ana.cookie, weddingId, item('Panelas', { imageId: before }));
      const url = `${base(weddingId)}/${pots.id}`;

      await send('patch', url, ana.cookie, { imageId: after }).expect(200);
      expect(await unusedSince(before)).toEqual(expect.any(Date));
      expect(await unusedSince(after)).toBeNull();
      const removed = await send('patch', url, ana.cookie, { imageId: null }).expect(200);
      expect(removed.body.image).toBeNull();
      expect(await unusedSince(after)).toEqual(expect.any(Date));

      const foreign = await readyImage(other.weddingId);
      const processing = await readyImage(weddingId);
      await db.siteImage.update({ where: { id: processing }, data: { status: 'processing' } });
      for (const imageId of [foreign, processing, uuidV7()]) {
        const refused = await send('patch', url, ana.cookie, { imageId }).expect(404);
        expect(refused.body.error).toBe('IMAGE_NOT_FOUND');
        await send('post', base(weddingId), ana.cookie, item('X', { imageId })).expect(404);
      }
    });
  });

  describe('A seção no Editor e no site (RN08)', () => {
    const editor = async (cookie: string, weddingId: string) =>
      (
        (await http().get(`/v1/weddings/${weddingId}/site`).set('Cookie', cookie).expect(200)).body
          .sections as { type: string; enabled: boolean; empty: boolean; title: string }[]
      ).find((section) => section.type === 'gifts');

    it('RN08 - nasce desligada, depois da FAQ, com o título Presentes; vazia sem presente aberto na lista', async () => {
      const { weddingId, ana } = await couple();

      expect(await editor(ana.cookie, weddingId)).toMatchObject({
        enabled: false,
        empty: true,
        title: 'Presentes',
        content: {},
      });
      const positions = await db.section.findMany({
        where: { weddingId },
        orderBy: { position: 'asc' },
        select: { type: true, position: true },
      });
      expect(positions.slice(-2)).toEqual([
        { type: 'faq', position: 6 },
        { type: 'gifts', position: 8 },
      ]);

      const gift = await create(ana.cookie, weddingId, item());
      expect((await editor(ana.cookie, weddingId))?.empty).toBe(false);
      await send('post', `${base(weddingId)}/${gift.id}/close`, ana.cookie).expect(200);
      expect((await editor(ana.cookie, weddingId))?.empty).toBe(true);
    });

    it('RN08 - a cerimonialista liga e salva o título; sem campo de conteúdo', async () => {
      const { weddingId, juliana } = await couple();
      const url = `/v1/weddings/${weddingId}/site/sections/gifts`;

      const saved = await send('put', url, juliana.cookie, {
        title: 'Nossos presentes',
        enabled: true,
        content: {},
      }).expect(200);
      const refused = await send('put', url, juliana.cookie, {
        title: 'Nossos presentes',
        enabled: true,
        content: { text: 'x' },
      }).expect(400);
      await send('put', url, juliana.cookie, { title: '', enabled: true, content: {} }).expect(400);

      expect(saved.body).toMatchObject({ type: 'gifts', enabled: true, title: 'Nossos presentes' });
      expect(refused.body.errors).toEqual([expect.objectContaining({ path: 'content.text' })]);
    });

    it('RN08 - a seção ligada ainda não sai na leitura pública do site', async () => {
      const { weddingId, ana } = await couple();
      const slug = `presentes-${randomUUID().slice(0, 8)}`;
      await db.wedding.update({
        where: { id: weddingId },
        data: {
          slug,
          status: 'published',
          publishedAt: new Date(),
          publicationSource: 'courtesy',
          eventDate: new Date('2027-05-15T00:00:00Z'),
          endDate: new Date('2027-08-15T00:00:00Z'),
        },
      });
      await create(ana.cookie, weddingId, item());
      await send('put', `/v1/weddings/${weddingId}/site/sections/gifts`, ana.cookie, {
        title: 'Presentes',
        enabled: true,
        content: {},
      }).expect(200);

      const site = await http().get(`/v1/sites/${slug}`).set('Origin', SITE_ORIGIN).expect(200);

      expect((site.body.sections as { type: string }[]).map(({ type }) => type)).not.toContain(
        'gifts',
      );
    });
  });

  describe('Quem e os estados do casamento (RN04 e RN09)', () => {
    it('RN04 - sem vínculo, o casamento não existe', async () => {
      const { weddingId } = await couple();
      const stranger = await signedInUser({ app });

      await list(stranger.cookie, weddingId).expect(404);
      await send('post', base(weddingId), stranger.cookie, item()).expect(404);
    });

    it.each([
      ['bloqueado', { blockedAt: new Date() }, 403, 'WEDDING_BLOCKED'],
      [
        'com a exclusão agendada',
        { deletionScheduledFor: new Date(Date.now() + 5 * 24 * HOUR) },
        409,
        'WEDDING_DELETION_SCHEDULED',
      ],
    ])(
      'RN09 - %s: a lista abre em leitura e as escritas recusam',
      async (_, data, status, error) => {
        const { weddingId, ana } = await couple();
        const gift = await create(ana.cookie, weddingId, item());
        await db.wedding.update({ where: { id: weddingId }, data });

        expect((await listed(ana.cookie, weddingId)).count).toBe(1);
        const url = `${base(weddingId)}/${gift.id}`;
        // Um pedido de cada vez: o supertest sobe o servidor ao criar o pedido.
        for (const call of [
          () => send('post', base(weddingId), ana.cookie, item()),
          () => send('patch', url, ana.cookie, { title: 'X' }),
        ])
          expect((await call().expect(status)).body.error).toBe(error);
        for (const action of ['close', 'reopen', 'move'])
          await send('post', `${url}/${action}`, ana.cookie, { direction: 'up' }).expect(status);
      },
    );

    it('RN09 - no expirado, o app segue editável', async () => {
      const { weddingId, ana } = await couple();
      await db.wedding.update({
        where: { id: weddingId },
        data: {
          status: 'expired',
          publishedAt: new Date(),
          publicationSource: 'courtesy',
          endDate: new Date('2026-01-01T00:00:00Z'),
        },
      });

      await create(ana.cookie, weddingId, item());
    });

    it('Backoffice - acesso RN08 - no Ver como o casal, a lista abre e nada é escrito', async () => {
      const { weddingId, ana } = await couple();
      const gift = await create(ana.cookie, weddingId, item());
      await declare(weddingId, gift);
      for (const role of ['admin', 'support'] as const) {
        const staff = await staffUser({ app, role });
        await send('post', `/v1/admin/weddings/${weddingId}/support-sessions`, staff.cookie, {
          reason: 'Casal pediu ajuda com a lista.',
        }).expect(201);

        expect((await listed(staff.cookie, weddingId)).data).toEqual([
          expect.objectContaining({ id: gift.id, hasDeclarations: true }),
        ]);
        const refused = await send('post', base(weddingId), staff.cookie, item()).expect(403);
        expect(refused.body.error).toBe('SUPPORT_READ_ONLY');
      }
    });
  });
});
