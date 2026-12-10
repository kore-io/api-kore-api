import { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  ACCESS_IP_LOG_WRITER,
  type AccessIpLogWriter,
} from '@/modules/logs/application/ports/access-ip-log-writer.port';
import { siteImageKeys } from '@/modules/site/domain/site-image';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { PublicSiteVisit } from '@/modules/site/application/public-site/public-site-visit.service';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const SITE_ORIGIN = process.env.SITE_URL ?? 'http://localhost:5174';
const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);
/** O que nunca sai na lista nem no site (RN09). */
const SECRETS = ['Beatriz Titular da Conta', 'ana***@gmail.com', 'cifrado', 'hash-'];

/** Sem chave, para o visitante: o aviso, sem cartões e sem quem assina. */
const NO_KEY = { state: 'no_key', signers: null, items: [] };

const ip = () => `198.51.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

/**
 * Os presentes no site (Presentes no site e Código Pix RN01 a RN04, RN09 e
 * RN11; Site público RN07 e RN10; decisões 375, D5 e D11, e 379).
 */
describe('Presentes no site (banco real)', () => {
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

  /** Ana & Marcos publicado, com a seção ligada. */
  async function published({ enabled = true }: { enabled?: boolean } = {}) {
    const ana = await signedInUser({ app });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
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
    if (enabled)
      await db.section.updateMany({
        where: { weddingId, type: 'gifts' },
        data: { enabled: true, title: 'Nossos presentes' },
      });
    return { weddingId, slug, ana, juliana };
  }
  const key = (weddingId: string, data: object = {}) =>
    db.pixKey.create({
      data: {
        weddingId,
        keyType: 'email',
        kind: 'first',
        keyEncrypted: 'cifrado',
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'ana***@gmail.com',
        holderName: 'Beatriz Titular da Conta',
        city: 'Campinas',
        status: 'active',
        confirmedAt: ago(HOUR),
        activeFrom: ago(HOUR),
        ...data,
      },
    });
  const gift = (weddingId: string, title: string, position: number, data: object = {}) =>
    db.gift.create({
      data: { weddingId, kind: 'item', title, amountCents: 45_000, position, ...data },
    });
  async function image(
    weddingId: string,
    status: 'ready' | 'processing' = 'ready',
  ): Promise<string> {
    const id = uuidV7();
    const keyToken = randomBytes(16).toString('hex');
    const keys = siteImageKeys({ keyToken });
    await db.siteImage.create({
      data: {
        id,
        keyToken,
        weddingId,
        status,
        storageKey: keys.display,
        thumbKey: keys.thumb,
        ogKey: keys.og,
        sizeBytes: 3,
        width: 10,
        height: 10,
        readyAt: new Date(),
      },
    });
    return id;
  }

  /** O cookie da prévia, gerada por quem é do casamento. */
  async function previewCookie({
    weddingId,
    slug,
    member,
  }: {
    weddingId: string;
    slug: string;
    member: string;
  }): Promise<string> {
    const link = await http()
      .post(`/v1/weddings/${weddingId}/site-previews`)
      .set('Cookie', member)
      .set('Origin', APP_ORIGIN)
      .send({ mode: 'visitor' })
      .expect(201);
    const token = new URL((link.body as { url: string }).url).searchParams.get('previa')!;
    const session = await http()
      .post(`/v1/sites/${slug}/preview-session`)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', ip())
      .send({ token })
      .expect(200);
    return ([] as string[])
      .concat(session.headers['set-cookie'] ?? [])
      .map((value) => value.split(';')[0])
      .join('; ');
  }

  const gifts = (slug: string, cookie?: string, from = ip()) => {
    const call = http()
      .get(`/v1/sites/${slug}/gifts`)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', from);
    return cookie ? call.set('Cookie', cookie) : call;
  };
  const site = (slug: string, cookie?: string) => {
    const call = http().get(`/v1/sites/${slug}`).set('Origin', SITE_ORIGIN);
    return cookie ? call.set('Cookie', cookie) : call;
  };
  const sectionOf = async (slug: string, cookie?: string) =>
    (
      (await site(slug, cookie).expect(200)).body.sections as {
        type: string;
        title: string;
        content: unknown;
      }[]
    ).find((section) => section.type === 'gifts');

  it('RN01, RN04 e RN09 - a lista sai na ordem, só com os da lista, sem nada da chave; o site mostra a seção depois da FAQ', async () => {
    const { weddingId, slug } = await published();
    await key(weddingId);
    const photo = await image(weddingId);
    const trip = await gift(weddingId, 'Lua de mel', 2, {
      kind: 'fund',
      amountCents: null,
      suggestedAmountsCents: [10_000, 20_000],
    });
    const pots = await gift(weddingId, 'Jogo de panelas', 1, {
      imageId: photo,
      description: 'Inox',
    });
    await gift(weddingId, 'Encerrado', 3, { closedAt: new Date() });
    await gift(weddingId, 'Na lixeira', 4, { deletedAt: new Date() });

    const accessLog = jest.spyOn(app.get<AccessIpLogWriter>(ACCESS_IP_LOG_WRITER), 'record');

    const response = await gifts(slug).expect(200);
    const view = await site(slug).expect(200);

    expect(response.body).toEqual({
      state: 'available',
      signers: null,
      items: [
        {
          id: pots.id,
          kind: 'item',
          title: 'Jogo de panelas',
          description: 'Inox',
          amountCents: 45_000,
          suggestedAmountsCents: null,
          myDeclaration: null,
          image: {
            url: expect.any(String),
            thumbUrl: expect.any(String),
            width: 10,
            height: 10,
          },
        },
        {
          id: trip.id,
          kind: 'fund',
          title: 'Lua de mel',
          description: null,
          amountCents: null,
          suggestedAmountsCents: [10_000, 20_000],
          myDeclaration: null,
          image: null,
        },
      ],
    });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(response.headers['access-control-allow-origin']).toBe(SITE_ORIGIN);
    expect(response.headers.vary).toContain('Origin');
    const sections = view.body.sections as { type: string }[];
    expect(sections.at(-1)).toEqual({
      type: 'gifts',
      title: 'Nossos presentes',
      content: { state: 'available' },
    });
    for (const secret of SECRETS) {
      expect(JSON.stringify(response.body)).not.toContain(secret);
      expect(JSON.stringify(view.body)).not.toContain(secret);
    }
    // Ler não grava acesso nenhum.
    expect(accessLog).not.toHaveBeenCalled();
  });

  it.each([
    ['sem chave nenhuma', null],
    [
      'com a primeira chave esperando o link',
      {
        status: 'pending_confirmation' as const,
        confirmedAt: null,
        activeFrom: null,
        confirmTokenHash: 'hash-do-link',
        confirmExpiresAt: new Date(Date.now() + HOUR),
      },
    ],
  ])(
    'RN02 - %s: a seção aparece com o aviso e sem cartões, mesmo sem presente',
    async (_, data) => {
      const { weddingId, slug } = await published();
      if (data) await key(weddingId, data);

      expect((await gifts(slug).expect(200)).body).toEqual(NO_KEY);
      expect((await sectionOf(slug))?.content).toEqual({ state: 'no_key' });

      await gift(weddingId, 'Panelas', 1);
      expect((await gifts(slug).expect(200)).body).toEqual(NO_KEY);
    },
  );

  it('Chave Pix do casal RN07 - a troca cuja hora chegou já conta como chave em vigor', async () => {
    const { weddingId, slug } = await published();
    await key(weddingId, { kind: 'change', status: 'pending_activation', activeFrom: ago(1000) });
    await gift(weddingId, 'Panelas', 1);

    expect((await gifts(slug).expect(200)).body.state).toBe('available');
  });

  it('RN02 - com chave e sem presente na lista, ou desligada: a seção some e a lista é SECTION_UNAVAILABLE', async () => {
    const empty = await published();
    await key(empty.weddingId);
    await gift(empty.weddingId, 'Encerrado', 1, { closedAt: new Date() });
    const off = await published({ enabled: false });
    await key(off.weddingId);
    await gift(off.weddingId, 'Panelas', 1);

    for (const { slug } of [empty, off]) {
      const refused = await gifts(slug).expect(404);
      expect(refused.body.error).toBe('SECTION_UNAVAILABLE');
      expect(refused.headers['cache-control']).toBe('private, no-store');
      expect(await sectionOf(slug)).toBeUndefined();
    }
  });

  it.each([
    [
      'rascunho',
      { status: 'draft' as const, publishedAt: null, publicationSource: null, endDate: null },
      404,
      'SITE_DRAFT',
    ],
    ['bloqueado', { blockedAt: new Date() }, 423, 'SITE_UNAVAILABLE'],
    ['expirado', { status: 'expired' as const }, 410, 'SITE_EXPIRED'],
    [
      'com a exclusão agendada',
      { deletionScheduledFor: new Date(Date.now() + 7 * 24 * HOUR) },
      410,
      'SITE_EXPIRED',
    ],
  ])('RN01 - %s: as respostas do site, sem presente nenhum', async (_, data, status, error) => {
    const { weddingId, slug } = await published();
    await key(weddingId);
    await gift(weddingId, 'Panelas', 1);
    await db.wedding.update({ where: { id: weddingId }, data });

    const refused = await gifts(slug).expect(status);

    expect(refused.body.error).toBe(error);
    expect(JSON.stringify(refused.body)).not.toContain('Panelas');
  });

  it.each(['post_event', 'grace'] as const)('RN01 - no %s a lista continua', async (status) => {
    const { weddingId, slug } = await published();
    await key(weddingId);
    await gift(weddingId, 'Panelas', 1);
    await db.wedding.update({
      where: { id: weddingId },
      data: { status, ...(status === 'grace' ? { graceUntil: new Date('2027-09-15') } : {}) },
    });

    expect((await gifts(slug).expect(200)).body.items).toHaveLength(1);
  });

  it('Site público RN04 - o endereço que não existe e o limite por IP do visitante, como no site', async () => {
    const from = ip();
    for (let attempt = 0; attempt < 20; attempt++)
      expect((await gifts('nao-existe-nunca', undefined, from).expect(404)).body.error).toBe(
        'SITE_NOT_FOUND',
      );

    await gifts('nao-existe-nunca', undefined, from).expect(429);
  });

  it('decisões 452 e 453 - sem IP válido no X-Forwarded-For, o limite do visitante conta pelo endereço do socket', async () => {
    const { weddingId, slug } = await published();
    await key(weddingId);
    await gift(weddingId, 'Panelas', 1);
    const visit = jest.spyOn(PublicSiteVisit.prototype, 'execute');

    await gifts(slug, undefined, 'not-an-ip');

    expect(visit.mock.calls.map(([input]) => input.ip)).toEqual([
      expect.stringMatching(/^(::ffff:)?127\.0\.0\.1$|^::1$/),
    ]);
    visit.mockRestore();
  });

  it('RN11 e Pré-visualização RN05 - a prévia mostra a seção também no rascunho, e a colaboradora também', async () => {
    const { weddingId, slug, juliana } = await published();
    await db.wedding.update({
      where: { id: weddingId },
      data: { status: 'draft', publishedAt: null, publicationSource: null, endDate: null },
    });
    await key(weddingId);
    await gift(weddingId, 'Panelas', 1);
    const cookie = await previewCookie({ weddingId, slug, member: juliana.cookie });

    const preview = await gifts(slug, cookie).expect(200);

    expect(preview.body).toMatchObject({ state: 'available', items: [{ title: 'Panelas' }] });
    expect((await sectionOf(slug, cookie))?.content).toEqual({ state: 'available' });
    // Sem a prévia, o rascunho continua rascunho.
    expect((await gifts(slug).expect(404)).body.error).toBe('SITE_DRAFT');
  });

  it('RN11 e RN04 - a prévia lista o mesmo que o site: sem os encerrados nem os da lixeira, a foto só se pronta; sem chave, só o aviso', async () => {
    const { weddingId, slug, ana } = await published();
    await key(weddingId);
    await gift(weddingId, 'Panelas', 1, { imageId: await image(weddingId, 'processing') });
    await gift(weddingId, 'Encerrado', 2, { closedAt: new Date() });
    await gift(weddingId, 'Na lixeira', 3, { deletedAt: new Date() });
    const cookie = await previewCookie({ weddingId, slug, member: ana.cookie });

    expect((await gifts(slug, cookie).expect(200)).body.items).toEqual([
      expect.objectContaining({ title: 'Panelas', image: null }),
    ]);

    await db.pixKey.deleteMany({ where: { weddingId } });
    expect((await gifts(slug, cookie).expect(200)).body).toEqual(NO_KEY);
    expect((await sectionOf(slug, cookie))?.content).toEqual({ state: 'no_key' });
  });

  it('RN04 - a foto que ainda não está pronta não sai na lista', async () => {
    const { weddingId, slug } = await published();
    await key(weddingId);
    await gift(weddingId, 'Panelas', 1, { imageId: await image(weddingId, 'processing') });

    expect((await gifts(slug).expect(200)).body.items).toEqual([
      expect.objectContaining({ title: 'Panelas', image: null }),
    ]);
  });

  it('RN02 - desligada e sem chave: nem o aviso, a lista é SECTION_UNAVAILABLE', async () => {
    const { weddingId, slug } = await published({ enabled: false });
    await gift(weddingId, 'Panelas', 1);

    expect((await gifts(slug).expect(404)).body.error).toBe('SECTION_UNAVAILABLE');
    expect(await sectionOf(slug)).toBeUndefined();
  });
});
