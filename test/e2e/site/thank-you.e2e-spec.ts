import { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { purgeWeddingData } from '@/modules/access/infrastructure/backoffice/wedding-purge';
import { SITE_CLOCK } from '@/modules/site/application/ports/site-clock.port';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const SITE_ORIGIN = 'http://localhost:5174';
const APP_ORIGIN = 'http://localhost:5173';
const DAY_MS = 86_400_000;
const MESSAGE = 'Foi lindo ter vocês com a gente.\nCom carinho!';

// O casamento é no futuro (a rotina de pós-evento de outra suíte não o alcança);
// a fase e a janela são as do relógio injetado, nunca as do relógio real.
const EVENT_DATE = localDate({
  at: new Date(Date.now() + 60 * DAY_MS),
  timezone: 'America/Sao_Paulo',
});
/** Um instante em São Paulo (UTC-3), a tantos dias do casamento. */
const at = (offset: number, time: string) => {
  const date = new Date(Date.parse(`${EVENT_DATE}T00:00:00Z`) + offset * DAY_MS);
  return new Date(`${date.toISOString().slice(0, 10)}T${time}:00-03:00`);
};

/** Agradecimento do Pós-evento (banco real). */
describe('Agradecimento do Pós-evento (banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let clock = at(0, '12:00');

  beforeAll(async () => {
    app = await createTestApp({
      override: (builder) => builder.overrideProvider(SITE_CLOCK).useValue({ now: () => clock }),
    });
    db = app.get(BackofficePrismaService);
  });

  beforeEach(() => {
    clock = at(0, '12:00');
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const ip = () => `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 250)).join('.')}`;
  const site = (slug: string, cookie?: string) => {
    const call = http()
      .get(`/v1/sites/${slug}`)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', ip());
    return cookie ? call.set('Cookie', cookie) : call;
  };
  const cookieOf = (response: request.Response) =>
    ([] as string[]).concat(response.headers['set-cookie'] ?? [])[0].split(';')[0];
  const editor = (cookie: string, weddingId: string) =>
    http().get(`/v1/weddings/${weddingId}/site`).set('Cookie', cookie).set('Origin', APP_ORIGIN);
  const save = (cookie: string, weddingId: string, body: object) =>
    http()
      .patch(`/v1/weddings/${weddingId}/site`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send(body);
  const change = (slug: string, cookie: string, body: object) =>
    http()
      .patch(`/v1/sites/${slug}/preview-session`)
      .set('Origin', SITE_ORIGIN)
      .set('Cookie', cookie)
      .send(body);
  const stored = async (weddingId: string) =>
    (await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).thankYouMessage;

  /** Ana e Marcos publicados, com a mesa e o QR ligados e um grupo confirmado. */
  async function wedding({
    message = MESSAGE,
    eventDate = EVENT_DATE,
    showQr = true,
  }: { message?: string | null; eventDate?: string | null; showQr?: boolean } = {}) {
    const ana = await signedInUser({ app, name: 'Ana' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    const slug = `ana-e-marcos-${randomUUID().slice(0, 8)}`;
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        slug,
        status: 'published',
        publishedAt: new Date(),
        eventDate: eventDate ? new Date(`${eventDate}T00:00:00Z`) : null,
        showTableOnSite: true,
        showQrOnSite: showQr,
        thankYouMessage: message,
      },
    });
    const party = await db.party.create({
      data: {
        weddingId,
        name: 'Família Moreira',
        linkToken: randomBytes(16).toString('base64url'),
      },
    });
    const table = await db.seatingTable.create({ data: { weddingId, name: 'Mesa 7', seats: 10 } });
    await db.guest.create({
      data: {
        weddingId,
        partyId: party.id,
        name: 'Luiz',
        rsvpStatus: 'confirmed',
        respondedAt: new Date(),
        seatingTableId: table.id,
      },
    });
    return { ana, juliana, weddingId, slug, party };
  }
  type Scene = Awaited<ReturnType<typeof wedding>>;

  /** O cabeçalho Cookie do grupo identificado pelo link do convite. */
  async function partyCookie({ slug, party }: Scene) {
    return cookieOf(
      await http()
        .post(`/v1/sites/${slug}/party-session`)
        .set('Origin', SITE_ORIGIN)
        .set('X-Forwarded-For', ip())
        .send({ token: party.linkToken })
        .expect(200),
    );
  }

  /** O cabeçalho Cookie da prévia, como visitante ou como o grupo. */
  async function previewCookie({ ana, weddingId, slug, party }: Scene, as: 'visitor' | 'party') {
    const { url } = (
      await http()
        .post(`/v1/weddings/${weddingId}/site-previews`)
        .set('Cookie', ana.cookie)
        .set('Origin', APP_ORIGIN)
        .send(as === 'party' ? { mode: as, partyId: party.id } : { mode: as })
        .expect(201)
    ).body as { url: string };
    return cookieOf(
      await http()
        .post(`/v1/sites/${slug}/preview-session`)
        .set('Origin', SITE_ORIGIN)
        .set('X-Forwarded-For', ip())
        .send({ token: new URL(url).searchParams.get('previa') })
        .expect(200),
    );
  }

  it('RN03 - a fase vira às 12:00 do dia seguinte; antes disso o texto não sai em lugar nenhum da resposta', async () => {
    const scene = await wedding();

    clock = at(1, '11:59');
    const before = await site(scene.slug).expect(200);
    expect(before.body).toMatchObject({
      phase: 'before',
      inEventWindow: true,
      thankYouMessage: null,
    });
    expect(JSON.stringify(before.body)).not.toContain('Foi lindo');

    clock = at(1, '12:00');
    const after = await site(scene.slug).expect(200);
    expect(after.body).toMatchObject({
      phase: 'after',
      inEventWindow: false,
      thankYouMessage: MESSAGE,
    });
  });

  it('RN03 (decisão 477) - a janela vem do servidor: da véspera às 00:00 em diante', async () => {
    const scene = await wedding();

    clock = at(-2, '23:59');
    expect((await site(scene.slug).expect(200)).body).toMatchObject({
      phase: 'before',
      inEventWindow: false,
    });
    clock = at(-1, '00:00');
    expect((await site(scene.slug).expect(200)).body).toMatchObject({
      phase: 'before',
      inEventWindow: true,
    });
  });

  it('RN03 - o corte é no fuso do casamento', async () => {
    const scene = await wedding();
    await db.wedding.update({
      where: { id: scene.weddingId },
      data: { timezone: 'America/Manaus' },
    });

    // 12:00 em São Paulo ainda são 11:00 em Manaus.
    clock = at(1, '12:00');
    expect((await site(scene.slug).expect(200)).body.phase).toBe('before');
    clock = at(1, '13:00');
    expect((await site(scene.slug).expect(200)).body.phase).toBe('after');
  });

  it('RN03 - em post_event antes das 12:00, a mesa e o QR continuam; depois, o grupo recebe o texto', async () => {
    const scene = await wedding();
    await db.wedding.update({ where: { id: scene.weddingId }, data: { status: 'post_event' } });
    const cookie = await partyCookie(scene);

    clock = at(1, '10:00');
    const morning = (await site(scene.slug, cookie).expect(200)).body;
    expect(morning).toMatchObject({ phase: 'before', thankYouMessage: null });
    expect(morning.viewer.party.table).toEqual({ together: 'Mesa 7' });
    expect(morning.viewer.party.entryQr.svg).toContain('<svg');

    clock = at(1, '12:00');
    const noon = (await site(scene.slug, cookie).expect(200)).body;
    expect(noon).toMatchObject({ phase: 'after', thankYouMessage: MESSAGE });
    expect(noon.viewer.party).toMatchObject({ table: null, entryQr: null });
  });

  it('RN02, RN04 e RN05 - sem texto do casal, `after` com nulo (o texto do Kore); as seções são as mesmas', async () => {
    const scene = await wedding({ message: null });

    clock = at(-10, '12:00');
    const before = (await site(scene.slug).expect(200)).body;
    clock = at(2, '12:00');
    const after = (await site(scene.slug).expect(200)).body;

    expect(after).toMatchObject({ phase: 'after', thankYouMessage: null });
    expect(after.sections).toEqual(before.sections);
  });

  it('RN13 - na carência o site segue no ar, com o agradecimento', async () => {
    const scene = await wedding();
    await db.wedding.update({ where: { id: scene.weddingId }, data: { status: 'grace' } });
    clock = at(2, '12:00');

    expect((await site(scene.slug).expect(200)).body).toMatchObject({
      phase: 'after',
      thankYouMessage: MESSAGE,
    });
  });

  it('RN09 - a prévia do link é a mesma antes e depois, sem o texto', async () => {
    const scene = await wedding();
    const link = () =>
      http().get(`/v1/public/sites/${scene.slug}/preview`).set('X-Forwarded-For', ip()).expect(200);

    clock = at(-10, '12:00');
    const before = (await link()).body;
    clock = at(2, '12:00');
    const after = (await link()).body;

    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain('Foi lindo');
  });

  it('RN10 - sem data, nada aparece, nem forçando Depois na prévia', async () => {
    const scene = await wedding({ eventDate: null });
    clock = at(400, '12:00');

    expect((await site(scene.slug).expect(200)).body).toMatchObject({
      phase: 'before',
      inEventWindow: false,
      thankYouMessage: null,
    });

    const cookie = await previewCookie(scene, 'party');
    const forced = await change(scene.slug, cookie, { phase: 'after' }).expect(200);
    expect(forced.body.phase).toBe('before');
    const preview = (await site(scene.slug, cookieOf(forced)).expect(200)).body;
    expect(preview).toMatchObject({ phase: 'before', thankYouMessage: null });
    expect(preview.viewer.party.entryQrPreview).toBe(true);
  });

  it('RN06 e RN07 - o casal e a cerimonialista gravam no Editor; vazio ou null volta ao texto do Kore', async () => {
    const scene = await wedding({ message: null });
    const { ana, juliana, weddingId } = scene;
    expect((await editor(ana.cookie, weddingId).expect(200)).body.thankYouMessage).toBeNull();

    const saved = await save(ana.cookie, weddingId, {
      thankYouMessage: '  Que festa!\r\nAté já\u0000  ',
    }).expect(200);
    expect(saved.body.thankYouMessage).toBe('Que festa!\nAté já');
    expect((await editor(ana.cookie, weddingId).expect(200)).body.thankYouMessage).toBe(
      'Que festa!\nAté já',
    );

    // Sem o campo, o texto não muda.
    await save(ana.cookie, weddingId, { city: 'Valinhos' }).expect(200);
    expect(await stored(weddingId)).toBe('Que festa!\nAté já');

    await save(juliana.cookie, weddingId, { thankYouMessage: 'Da assessoria' }).expect(200);
    expect(await stored(weddingId)).toBe('Da assessoria');

    for (const empty of ['', '  \n ', null]) {
      await save(ana.cookie, weddingId, { thankYouMessage: 'x' }).expect(200);
      const cleared = await save(ana.cookie, weddingId, { thankYouMessage: empty }).expect(200);
      expect(cleared.body.thankYouMessage).toBeNull();
      expect(await stored(weddingId)).toBeNull();
    }

    const stranger = await signedInUser({ app, name: 'Outra' });
    await save(stranger.cookie, weddingId, { thankYouMessage: 'x' }).expect(404);
  });

  it('RN07 - texto simples: o HTML e o link saem como foram escritos', async () => {
    const scene = await wedding({ message: null });
    const markup = '<b>Oi</b> <script>alert(1)</script> [site](https://exemplo.com)';

    await save(scene.ana.cookie, scene.weddingId, { thankYouMessage: markup }).expect(200);

    clock = at(1, '12:00');
    expect((await site(scene.slug).expect(200)).body.thankYouMessage).toBe(markup);
  });

  it('RN01 - até 600 caracteres, contados como o banco conta; passou, 400 MAX_LENGTH', async () => {
    const { ana, weddingId } = await wedding({ message: null });
    const tooLong = {
      path: 'thankYouMessage',
      code: 'MAX_LENGTH',
      params: { max: 600 },
    };

    // As pontas aparadas não contam.
    await save(ana.cookie, weddingId, { thankYouMessage: ` ${'a'.repeat(600)} ` }).expect(200);
    const over = await save(ana.cookie, weddingId, { thankYouMessage: 'a'.repeat(601) }).expect(
      400,
    );
    expect(over.body.errors).toEqual([tooLong]);

    // Um emoji com seletor de variação são dois caracteres no banco: nunca 500.
    await save(ana.cookie, weddingId, { thankYouMessage: '❤️'.repeat(300) }).expect(200);
    const emoji = await save(ana.cookie, weddingId, { thankYouMessage: '❤️'.repeat(301) }).expect(
      400,
    );
    expect(emoji.body.errors).toEqual([tooLong]);
    // Fora do plano básico (par substituto), um caractere só.
    await save(ana.cookie, weddingId, { thankYouMessage: '🎉'.repeat(600) }).expect(200);

    await save(ana.cookie, weddingId, { thankYouMessage: 42 }).expect(400);
  });

  it('RN06 - casamento bloqueado ou com a exclusão agendada não grava', async () => {
    const blocked = await wedding();
    await db.wedding.update({ where: { id: blocked.weddingId }, data: { blockedAt: new Date() } });
    const refused = await save(blocked.ana.cookie, blocked.weddingId, {
      thankYouMessage: 'novo',
    }).expect(403);
    expect(refused.body.error).toBe('WEDDING_BLOCKED');
    expect(await stored(blocked.weddingId)).toBe(MESSAGE);

    const leaving = await wedding();
    await db.wedding.update({
      where: { id: leaving.weddingId },
      data: {
        deletionScheduledFor: at(30, '00:00'),
        deletionRequestedByUserId: leaving.ana.userId,
      },
    });
    const scheduled = await save(leaving.ana.cookie, leaving.weddingId, {
      thankYouMessage: 'novo',
    }).expect(409);
    expect(scheduled.body.error).toBe('WEDDING_DELETION_SCHEDULED');
    expect(await stored(leaving.weddingId)).toBe(MESSAGE);

    // RN13: fora do ar, página neutra, sem o agradecimento.
    clock = at(2, '12:00');
    for (const [slug, status] of [
      [blocked.slug, 423],
      [leaving.slug, 410],
    ] as const)
      expect(JSON.stringify((await site(slug).expect(status)).body)).not.toContain('Foi lindo');
  });

  it('RN06 - Antes · Depois na prévia: a fase escolhida vale, sem janela quando não é a real', async () => {
    const scene = await wedding();
    clock = at(-10, '12:00');
    const cookie = await previewCookie(scene, 'visitor');

    const real = (await site(scene.slug, cookie).expect(200)).body;
    expect(real).toMatchObject({ phase: 'before', thankYouMessage: null });
    expect(real.viewer.preview.phase).toBe('before');

    const changed = await change(scene.slug, cookie, { phase: 'after' }).expect(200);
    expect(changed.body).toEqual({ mode: 'visitor', party: null, phase: 'after' });
    const after = (await site(scene.slug, cookieOf(changed)).expect(200)).body;
    expect(after).toMatchObject({ phase: 'after', inEventWindow: false, thankYouMessage: MESSAGE });
    expect(after.viewer.preview.phase).toBe('after');

    // Trocar o modo mantém a fase escolhida.
    const asParty = await change(scene.slug, cookieOf(changed), {
      mode: 'party',
      partyId: scene.party.id,
    }).expect(200);
    expect(asParty.body).toMatchObject({ mode: 'party', phase: 'after' });
    const partyAfter = (await site(scene.slug, cookieOf(asParty)).expect(200)).body;
    expect(partyAfter).toMatchObject({ phase: 'after', thankYouMessage: MESSAGE });
    expect(partyAfter.viewer.party.tableHiddenReason).toBe('after_window');

    // Voltar para Antes mantém o grupo.
    const back = await change(scene.slug, cookieOf(asParty), { phase: 'before' }).expect(200);
    expect(back.body).toMatchObject({
      mode: 'party',
      party: { id: scene.party.id },
      phase: 'before',
    });

    // No dia: forçar Antes (a real) mantém a janela; forçar Depois a tira.
    clock = at(0, '12:00');
    expect((await site(scene.slug, cookieOf(back)).expect(200)).body.inEventWindow).toBe(true);
    expect((await site(scene.slug, cookieOf(changed)).expect(200)).body.inEventWindow).toBe(false);
  });

  it('RN06 - o PATCH da prévia pede pelo menos um dos três; partyId sozinho troca o grupo', async () => {
    const scene = await wedding();
    const cookie = await previewCookie(scene, 'visitor');

    await change(scene.slug, cookie, {}).expect(400);
    await change(scene.slug, cookie, { phase: null }).expect(400);
    await change(scene.slug, cookie, { phase: 'depois' }).expect(400);
    await change(scene.slug, cookie, { mode: null }).expect(400);
    await change(scene.slug, cookie, { partyId: 'x' }).expect(400);
    const byParty = await change(scene.slug, cookie, { partyId: scene.party.id }).expect(200);
    expect(byParty.body).toMatchObject({ mode: 'party', party: { id: scene.party.id } });
  });

  it('RN03 (decisões 479 e 484(13)) - a nota do QR na prévia: antes e dentro da janela, sim; depois, não', async () => {
    const scene = await wedding();
    const cookie = await previewCookie(scene, 'party');
    const note = async (previewHeader = cookie) => {
      const { body } = await site(scene.slug, previewHeader).expect(200);
      return (body as { viewer: { party: { entryQrPreview: boolean } } }).viewer.party
        .entryQrPreview;
    };

    clock = at(-13, '12:00');
    expect(await note()).toBe(true);
    clock = at(0, '12:00');
    expect(await note()).toBe(true);
    clock = at(2, '12:00');
    expect(await note()).toBe(false);

    // Forçada em Antes, aparece; forçada em Depois, some.
    const before = cookieOf(await change(scene.slug, cookie, { phase: 'before' }).expect(200));
    expect(await note(before)).toBe(true);
    clock = at(-13, '12:00');
    const after = cookieOf(await change(scene.slug, cookie, { phase: 'after' }).expect(200));
    expect(await note(after)).toBe(false);

    const off = await wedding({ showQr: false });
    const offCookie = await previewCookie(off, 'party');
    expect((await site(off.slug, offCookie).expect(200)).body.viewer.party.entryQrPreview).toBe(
      false,
    );
  });

  it('RN13 - o expurgo apaga o texto, e o banco não deixa lápide com ele', async () => {
    const { weddingId } = await wedding();

    await db.$transaction((tx) => purgeWeddingData({ tx, weddingId, now: new Date() }));

    expect(await stored(weddingId)).toBeNull();
    await expect(
      db.wedding.update({ where: { id: weddingId }, data: { thankYouMessage: 'voltei' } }),
    ).rejects.toThrow(/chk_weddings_thank_you_tombstone/);
  });

  it('RN01 e RN07 - o banco recusa texto vazio ou com mais de 600 caracteres', async () => {
    const { weddingId } = await wedding({ message: null });

    for (const thankYouMessage of ['', 'a'.repeat(601)])
      await expect(
        db.wedding.update({ where: { id: weddingId }, data: { thankYouMessage } }),
      ).rejects.toThrow(/chk_weddings_thank_you_message/);
  });
});
