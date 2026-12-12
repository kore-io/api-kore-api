import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  EVENT_STAFF_STORE,
  type EventStaffStore,
} from '@/modules/access/application/ports/event-staff-store.port';
import { isReservedSlug } from '@/modules/access/domain/weddings/wedding-signup';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { RATE_LIMIT_CLOCK } from '@/shared/rate-limit/ip-failure-limit';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, messageText, waitForInbox } from '../support/harness/mailpit';
import { openSession, signedInUser, staffUser } from '../support/harness/sessions';
import { seedInvitation } from '../support/factories/invitations';
import { seedReferrer } from '../support/factories/referrers';
import { seedReferrerWedding, seedWedding } from '../support/factories/weddings';
import { markAccountDeleted } from '../support/factories/deleted-accounts';

const APP_ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60_000;
const TERMS = '2026-09';
const CONFIDENTIALITY = '2026-12';

/** Meia-noite UTC daqui a `days` dias: a data do casamento. */
const inDays = (days: number) =>
  new Date(`${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T00:00:00Z`);
const email = (name = 'carla') => `${name}.${randomUUID()}@exemplo.kore.local`;
const hash = (token: string) => createHash('sha256').update(token).digest('base64url');

/** A equipe do evento até o aceite (Equipe do evento RN03, RN04, RN09 a RN11 e RN14). */
describe('Equipe do evento: convite e aceite (banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  // O limite por IP conta pelo minuto deste relógio. Cada rodada começa num
  // minuto próprio, para as chaves de uma não valerem na outra.
  let limitClock = new Date(Date.UTC(2030, 0, 1) + Math.floor(Math.random() * 1e6) * 60_000);

  beforeAll(async () => {
    app = await createTestApp({
      override: (builder) =>
        builder.overrideProvider(RATE_LIMIT_CLOCK).useValue({ now: () => limitClock }),
    });
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
  });

  beforeEach(() => {
    limitClock = new Date(limitClock.getTime() + 60_000);
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const send = (method: 'post' | 'delete', url: string, cookie: string, body?: object) =>
    http()[method](url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  const base = (weddingId: string) => `/v1/weddings/${weddingId}/event-staff`;
  const invite = (cookie: string, weddingId: string, to: string) =>
    send('post', base(weddingId), cookie, { email: to });
  const resend = (cookie: string, weddingId: string, id: string) =>
    send('post', `${base(weddingId)}/${id}/resend`, cookie);
  const remove = (cookie: string, weddingId: string, id: string) =>
    send('delete', `${base(weddingId)}/${id}`, cookie);
  const list = async (cookie: string, weddingId: string) =>
    (await http().get(base(weddingId)).set('Cookie', cookie).expect(200)).body as {
      data: {
        id: string;
        email: string;
        name: string | null;
        status: string;
        invitedBy: string | null;
        invitedByMembershipId: string | null;
        expiresAt: string | null;
      }[];
      window: { start: string; end: string } | null;
      count: number;
      limit: number;
      suggestions: string[];
    };
  const read = (token: string, cookie?: string) => {
    const call = http().get(`/v1/event-staff-invitations/${token}`);
    return cookie ? call.set('Cookie', cookie) : call;
  };
  const accept = (token: string, cookie: string, body: object = {}) =>
    send('post', `/v1/event-staff-invitations/${token}/accept`, cookie, body);
  const both = { termsVersion: TERMS, confidentialityVersion: CONFIDENTIALITY };

  /**
   * Atrasa a contagem do dia, que fica entre a leitura dos limites e a gravação:
   * sem as travas, os pedidos juntos leem o mesmo número.
   */
  async function slowly<T>(work: () => Promise<T>): Promise<T> {
    const store = app.get<EventStaffStore>(EVENT_STAFF_STORE);
    const original = store.sendsSince.bind(store);
    const slow = jest.spyOn(store, 'sendsSince').mockImplementation(async (input) => {
      const count = await original(input);
      await new Promise((resolve) => setTimeout(resolve, 150));
      return count;
    });
    try {
      return await work();
    } finally {
      slow.mockRestore();
    }
  }

  const row = (id: string) => db.eventStaffAccess.findUniqueOrThrow({ where: { id } });
  const logs = (weddingId: string) =>
    db.applicationLog.findMany({
      where: { weddingId, action: { startsWith: 'event_staff.' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

  /** Ana (dona) e Juliana (cerimonialista), com o casamento daqui a `days` dias. */
  async function wedding(days: number | null = 60) {
    const ana = await signedInUser({ app, name: 'Ana Beatriz' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    if (days !== null)
      await db.wedding.update({ where: { id: weddingId }, data: { eventDate: inDays(days) } });
    return { weddingId, ana, juliana };
  }

  /** Um convite direto no banco, com o token na mão. */
  async function seedStaff({
    weddingId,
    grantedByUserId,
    to = email(),
    userId,
    expiresAt = new Date(Date.now() + 30 * DAY),
  }: {
    weddingId: string;
    grantedByUserId: string;
    to?: string;
    /** Com a pessoa, o acesso nasce aceito. */
    userId?: string;
    expiresAt?: Date;
  }) {
    const token = randomBytes(32).toString('base64url');
    const { id } = await db.eventStaffAccess.create({
      data: {
        weddingId,
        email: to,
        grantedByUserId,
        tokenHash: hash(token),
        expiresAt,
        ...(userId ? { userId, status: 'accepted', acceptedAt: new Date() } : {}),
      },
      select: { id: true },
    });
    return { id, token, email: to };
  }

  /** A pessoa convidada, já com sessão. */
  async function guest(name: string | null = 'Carla Souza') {
    const person = await signedInUser({ app, name: 'Carla Souza' });
    if (name === null) await db.user.update({ where: { id: person.userId }, data: { name: null } });
    return person;
  }

  async function tokenFromEmail(to: string, count = 1): Promise<string[]> {
    const messages = await waitForInbox({ to, count });
    const tokens: string[] = [];
    for (const message of messages) {
      const match = /\/convite-equipe\/([A-Za-z0-9_-]+)/.exec(
        await messageText({ id: message.ID }),
      );
      if (match?.[1]) tokens.push(match[1]);
    }
    return tokens;
  }

  it('Conta RN11 - quem convidou com a conta excluída vem sem nome e com a marca, na lista e no convite', async () => {
    const { weddingId, ana, juliana } = await wedding();
    const staff = await seedStaff({ weddingId, grantedByUserId: juliana.userId, to: email() });
    expect((await list(ana.cookie, weddingId)).data[0]).toMatchObject({
      invitedByAccountDeleted: false,
    });
    expect((await read(staff.token).expect(200)).body.invitedByAccountDeleted).toBe(false);

    await markAccountDeleted({ db, userId: juliana.userId });

    expect((await list(ana.cookie, weddingId)).data[0]).toMatchObject({
      invitedBy: null,
      invitedByAccountDeleted: true,
    });
    expect((await read(staff.token).expect(200)).body).toMatchObject({
      invitedBy: '',
      invitedByAccountDeleted: true,
    });
  });

  describe('Convidar (RN03, RN04, RN14)', () => {
    it('RN03 e RN04 - a cerimonialista convida; o e-mail leva só o casal e quem convidou, com o link', async () => {
      const { weddingId, ana, juliana } = await wedding();
      const to = email();

      const response = await invite(juliana.cookie, weddingId, to.toUpperCase()).expect(201);

      expect(response.body).toMatchObject({ email: to });
      const [message] = await waitForInbox({ to });
      expect(message?.Subject).toBe(
        'Juliana convidou você para ajudar no casamento de Ana e Marcos',
      );
      const text = await messageText({ id: message?.ID ?? '' });
      expect(text).toContain('http://localhost:5173/convite-equipe/');
      expect(text).not.toContain('Campinas');
      expect(text).not.toContain('Este é um convite novo');
      const seen = await list(ana.cookie, weddingId);
      expect(seen.data).toEqual([
        expect.objectContaining({
          id: response.body.id,
          email: to,
          name: null,
          status: 'pending',
          invitedBy: 'Juliana Prado',
        }),
      ]);
      expect(seen).toMatchObject({ count: 1, limit: 10, suggestions: [] });
      expect(seen.window).not.toBeNull();
      const [log] = await logs(weddingId);
      expect(log).toMatchObject({ action: 'event_staff.invited', entityId: response.body.id });
      expect(JSON.stringify(log)).not.toContain('exemplo.kore.local');
    });

    it('RN03 - o casal sem cerimonialista convida, e o nome no e-mail é o do casal', async () => {
      const ana = await signedInUser({ app, name: 'Ana Beatriz' });
      const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
      const to = email();

      await invite(ana.cookie, weddingId, to).expect(201);

      const [message] = await waitForInbox({ to });
      expect(message?.Subject).toBe('Ana convidou você para ajudar no casamento de Ana e Marcos');
    });

    it('RN03 - as sugestões são só as de quem pede, de todos os casamentos', async () => {
      const first = await wedding();
      const second = await wedding();
      await db.membership.create({
        data: { weddingId: second.weddingId, userId: first.ana.userId, role: 'collaborator' },
      });
      const to = email();
      await invite(first.ana.cookie, first.weddingId, to).expect(201);

      expect((await list(first.ana.cookie, second.weddingId)).suggestions).toEqual([to]);
      expect((await list(first.juliana.cookie, first.weddingId)).suggestions).toEqual([]);
    });

    it.each([[{}], [{ email: 'sem-arroba' }], [{ email: null }]])(
      'RN03 - recusa %j com 400',
      async (body) => {
        const { weddingId, ana } = await wedding();
        await send('post', base(weddingId), ana.cookie, body).expect(400);
      },
    );

    it('RN03 - quem já tem vínculo é recusado, e há um convite ou acesso ativo por e-mail', async () => {
      const { weddingId, ana, juliana } = await wedding();
      const member = await invite(juliana.cookie, weddingId, ana.email.toUpperCase()).expect(409);
      expect(member.body.error).toBe('ALREADY_MEMBER');

      const pending = email();
      await invite(ana.cookie, weddingId, pending).expect(201);
      const accepted = await guest();
      await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        to: accepted.email,
        userId: accepted.userId,
      });
      for (const to of [pending, accepted.email]) {
        const again = await invite(juliana.cookie, weddingId, to).expect(409);
        expect(again.body.error).toBe('EVENT_STAFF_ALREADY_INVITED');
      }
    });

    it('RN03 - o convite vencido dá lugar a um novo', async () => {
      const { weddingId, ana } = await wedding();
      const old = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        expiresAt: new Date(Date.now() - 1000),
      });
      expect((await list(ana.cookie, weddingId)).data[0]?.status).toBe('expired');

      await invite(ana.cookie, weddingId, old.email).expect(201);

      expect((await row(old.id)).revokedAt).not.toBeNull();
      expect((await list(ana.cookie, weddingId)).data).toHaveLength(1);
    });

    it('RN03 (407(4)) - 10 pessoas: contam os aceitos e os pendentes não vencidos', async () => {
      const { weddingId, ana } = await wedding();
      for (let index = 0; index < 9; index += 1) {
        const person = await guest();
        await seedStaff({
          weddingId,
          grantedByUserId: ana.userId,
          to: person.email,
          userId: person.userId,
        });
      }
      const pending = await seedStaff({ weddingId, grantedByUserId: ana.userId });

      const full = await invite(ana.cookie, weddingId, email()).expect(409);

      expect(full.body.error).toBe('EVENT_STAFF_LIMIT_REACHED');
      expect((await list(ana.cookie, weddingId)).count).toBe(10);
      await db.eventStaffAccess.update({
        where: { id: pending.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await invite(ana.cookie, weddingId, email()).expect(201);
      // Reenviar o vencido o traria de volta à conta, que já está cheia.
      const back = await resend(ana.cookie, weddingId, pending.id).expect(409);
      expect(back.body.error).toBe('EVENT_STAFF_LIMIT_REACHED');
    });

    it('RN03 - quatro convites juntos pela última vaga: entra um só', async () => {
      const { weddingId, ana, juliana } = await wedding();
      for (let index = 0; index < 9; index += 1)
        await seedStaff({ weddingId, grantedByUserId: ana.userId });

      const answers = await slowly(() =>
        Promise.all(
          [ana, juliana, ana, juliana].map(({ cookie }) => invite(cookie, weddingId, email())),
        ),
      );

      expect(answers.map(({ status }) => status).sort()).toEqual([201, 409, 409, 409]);
    });

    /** `count` envios de hoje no nome da pessoa. */
    const sends = (weddingId: string, senderUserId: string, count: number, at = new Date()) =>
      db.eventStaffInviteSend.createMany({
        data: Array.from({ length: count }, () => ({
          id: uuidV7(),
          weddingId,
          senderUserId,
          createdAt: at,
        })),
      });

    it('RN03 (417(4)) - 20 por dia de quem convida, somando os casamentos; o reenvio conta', async () => {
      const first = await wedding();
      const second = await wedding();
      await db.membership.create({
        data: { weddingId: second.weddingId, userId: first.ana.userId, role: 'collaborator' },
      });
      await sends(first.weddingId, first.ana.userId, 12);
      await sends(second.weddingId, first.ana.userId, 6);
      // Os de ontem não contam.
      await sends(first.weddingId, first.ana.userId, 5, new Date(Date.now() - 2 * DAY));
      const sent = await invite(first.ana.cookie, first.weddingId, email()).expect(201);
      await resend(first.ana.cookie, first.weddingId, sent.body.id as string).expect(200);

      const refused = await invite(first.ana.cookie, second.weddingId, email()).expect(429);

      expect(refused.body.error).toBe('RATE_LIMITED');
      await resend(first.ana.cookie, first.weddingId, sent.body.id as string).expect(429);
      // O limite é de quem convida.
      await invite(first.juliana.cookie, first.weddingId, email()).expect(201);
    });

    it('RN03 - quatro convites juntos em dois casamentos pelo vigésimo: sai um só', async () => {
      const first = await wedding();
      const second = await wedding();
      await db.membership.create({
        data: { weddingId: second.weddingId, userId: first.ana.userId, role: 'collaborator' },
      });
      await sends(first.weddingId, first.ana.userId, 19);

      const answers = await slowly(() =>
        Promise.all(
          [first, second, first, second].map(({ weddingId }) =>
            invite(first.ana.cookie, weddingId, email()),
          ),
        ),
      );

      expect(answers.map(({ status }) => status).sort()).toEqual([201, 429, 429, 429]);
    });

    it('RN04 - depois da janela não se convida nem se reenvia', async () => {
      const { weddingId, ana } = await wedding(-10);
      const old = await seedStaff({ weddingId, grantedByUserId: ana.userId });

      for (const call of [
        () => invite(ana.cookie, weddingId, email()),
        () => resend(ana.cookie, weddingId, old.id),
      ])
        expect((await call().expect(409)).body.error).toBe('EVENT_STAFF_WINDOW_ENDED');
      // O convite também venceu junto com a janela.
      expect((await list(ana.cookie, weddingId)).data[0]?.status).toBe('expired');
    });

    it('RN04 - o convite vale até o fim da janela quando ele vem antes dos 30 dias; sem data, 30 dias', async () => {
      const soon = await wedding(5);
      const sent = await invite(soon.ana.cookie, soon.weddingId, email()).expect(201);
      const { window } = await list(soon.ana.cookie, soon.weddingId);
      expect(sent.body.expiresAt).toBe(window?.end);

      const dateless = await wedding(null);
      const open = await invite(dateless.ana.cookie, dateless.weddingId, email()).expect(201);
      const days = (Date.parse(open.body.expiresAt as string) - Date.now()) / DAY;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
      expect((await list(dateless.ana.cookie, dateless.weddingId)).window).toBeNull();
    });

    it('RN04 - reenviar manda um link novo, e o anterior deixa de valer', async () => {
      const { weddingId, ana } = await wedding();
      const to = email();
      const sent = await invite(ana.cookie, weddingId, to).expect(201);
      const [first] = await tokenFromEmail(to);

      await resend(ana.cookie, weddingId, sent.body.id as string).expect(200);

      const tokens = await tokenFromEmail(to, 2);
      const second = tokens.find((token) => token !== first) ?? '';
      expect((await read(first ?? '').expect(410)).body.error).toBe('INVITATION_INVALID');
      await read(second).expect(200);
      expect((await logs(weddingId)).map(({ action }) => action)).toEqual([
        'event_staff.invited',
        'event_staff.invite_resent',
      ]);
    });

    it('RN04 - não há o que reenviar num acesso aceito nem num que não existe', async () => {
      const { weddingId, ana } = await wedding();
      const person = await guest();
      const accepted = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        to: person.email,
        userId: person.userId,
      });

      for (const id of [accepted.id, randomUUID(), 'nao-e-uuid'])
        expect((await resend(ana.cookie, weddingId, id).expect(404)).body.error).toBe(
          'EVENT_STAFF_NOT_FOUND',
        );
    });

    it('decisão 480(5) - a lista diz o vínculo de quem convidou, mesmo com o nome repetido; nulo quando o vínculo acabou', async () => {
      const { weddingId, ana, juliana } = await wedding();
      // Uma dona com o mesmo nome da cerimonialista: só o id separa as duas.
      const namesake = await signedInUser({ app, name: 'Juliana Prado' });
      await db.membership.create({ data: { weddingId, userId: namesake.userId, role: 'owner' } });
      // Juliana colabora em outro casamento: o vínculo de lá não vale aqui.
      await seedWedding({
        db,
        ownerId: (await signedInUser({ app, name: 'Bia' })).userId,
        collaboratorIds: [juliana.userId],
      });
      const membershipOf = async (userId: string) =>
        (await db.membership.findFirstOrThrow({ where: { weddingId, userId } })).id;
      const hers = await seedStaff({ weddingId, grantedByUserId: juliana.userId });
      const theirs = await seedStaff({ weddingId, grantedByUserId: namesake.userId });
      const inviters = async (cookie: string) =>
        Object.fromEntries(
          (await list(cookie, weddingId)).data.map((person) => [
            person.id,
            person.invitedByMembershipId,
          ]),
        );
      const both = {
        [hers.id]: await membershipOf(juliana.userId),
        [theirs.id]: await membershipOf(namesake.userId),
      };

      expect(await inviters(ana.cookie)).toEqual(both);
      expect(await inviters(juliana.cookie)).toEqual(both);

      await send(
        'delete',
        `/v1/weddings/${weddingId}/memberships/${both[theirs.id]}`,
        namesake.cookie,
      ).expect(204);

      expect(await inviters(ana.cookie)).toEqual({ ...both, [theirs.id]: null });
      expect((await list(ana.cookie, weddingId)).data.map(({ invitedBy }) => invitedBy)).toEqual([
        'Juliana Prado',
        'Juliana Prado',
      ]);
    });

    it('459(3) - os caminhos da equipe são slugs reservados', () => {
      expect(isReservedSlug({ slug: 'convite-equipe' })).toBe(true);
      expect(isReservedSlug({ slug: 'equipe' })).toBe(true);
    });
  });

  describe('Quem e os estados do casamento (RN03, RN07, RN11)', () => {
    const writes = (cookie: string, weddingId: string, id: string) => [
      () => invite(cookie, weddingId, email()),
      () => resend(cookie, weddingId, id),
      () => remove(cookie, weddingId, id),
    ];

    it('RN07 - sem vínculo, e a própria equipe, o casamento não existe', async () => {
      const { weddingId, ana } = await wedding();
      const person = await guest();
      const mine = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        to: person.email,
        userId: person.userId,
      });

      await http().get(base(weddingId)).set('Cookie', person.cookie).expect(404);
      for (const call of writes(person.cookie, weddingId, mine.id))
        expect((await call().expect(404)).body.error).toBe('WEDDING_NOT_FOUND');
    });

    it('RN03 - o vendedor colaborador não vê nem mexe na equipe', async () => {
      const seller = await seedReferrer({ db, kind: 'seller', name: 'Lucas Lima' });
      const { weddingId } = await seedReferrerWedding({
        db,
        referrerUserId: seller.userId,
        referrerKind: 'seller',
      });
      const cookie = await openSession({ app, userId: seller.userId });

      await http().get(base(weddingId)).set('Cookie', cookie).expect(403);
      for (const call of writes(cookie, weddingId, uuidV7()))
        expect((await call().expect(403)).body.error).toBe('ACTION_NOT_ALLOWED');
    });

    it.each([
      ['bloqueado', { blockedAt: new Date() }, 403, 'WEDDING_BLOCKED'],
      [
        'com a exclusão agendada',
        { deletionScheduledFor: new Date(Date.now() + 5 * DAY) },
        409,
        'WEDDING_DELETION_SCHEDULED',
      ],
    ])(
      'RN11 - %s: não convida, não reenvia, não remove nem aceita',
      async (_, data, status, error) => {
        const { weddingId, ana } = await wedding();
        const person = await guest();
        const pending = await seedStaff({
          weddingId,
          grantedByUserId: ana.userId,
          to: person.email,
        });
        await db.wedding.update({ where: { id: weddingId }, data });

        expect((await list(ana.cookie, weddingId)).data).toHaveLength(1);
        for (const call of writes(ana.cookie, weddingId, pending.id))
          expect((await call().expect(status)).body.error).toBe(error);
        const refused = await accept(pending.token, person.cookie, both).expect(status);
        expect(refused.body.error).toBe(error);
        expect((await row(pending.id)).status).toBe('pending');
      },
    );

    it('RN11 e RN15 - no Ver como o casal, a equipe é só leitura, com os nomes, o e-mail mascarado e sem sugestões', async () => {
      const { weddingId, ana } = await wedding();
      const person = await guest();
      const accepted = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        to: person.email,
        userId: person.userId,
      });
      const staff = await staffUser({ app, role: 'support' });
      await send('post', `/v1/admin/weddings/${weddingId}/support-sessions`, staff.cookie, {
        reason: 'Casal pediu ajuda com a equipe.',
      }).expect(201);

      const seen = await list(staff.cookie, weddingId);

      expect(seen.data).toEqual([
        expect.objectContaining({
          id: accepted.id,
          email: `${person.email.slice(0, 3)}***@${person.email.split('@')[1]}`,
          name: 'Carla Souza',
          status: 'accepted',
          invitedBy: 'Ana Beatriz',
          invitedByMembershipId: (
            await db.membership.findFirstOrThrow({ where: { weddingId, userId: ana.userId } })
          ).id,
          expiresAt: null,
        }),
      ]);
      expect(JSON.stringify(seen)).not.toContain(person.email);
      expect(seen.suggestions).toEqual([]);
      // Para o casal, o e-mail segue inteiro.
      expect((await list(ana.cookie, weddingId)).data).toEqual([
        expect.objectContaining({ email: person.email }),
      ]);
      for (const call of writes(staff.cookie, weddingId, accepted.id))
        expect((await call().expect(403)).body.error).toBe('SUPPORT_READ_ONLY');
    });
  });

  describe('Abrir o convite (RN04)', () => {
    it('RN04 - sem sessão, vê o casal, a data, a cidade e quem convidou, sem nenhum e-mail', async () => {
      const { weddingId, juliana } = await wedding();
      await db.wedding.update({ where: { id: weddingId }, data: { timezone: 'America/Manaus' } });
      const pending = await seedStaff({ weddingId, grantedByUserId: juliana.userId });

      const response = await read(pending.token).expect(200);

      expect(response.body).toEqual({
        wedding: {
          names: 'Ana & Marcos',
          eventDate: inDays(60).toISOString().slice(0, 10),
          timezone: 'America/Manaus',
          city: 'Campinas',
          state: 'SP',
        },
        invitedBy: 'Juliana',
        invitedByAccountDeleted: false,
        window: { start: expect.any(String), end: expect.any(String) },
        terms: {
          termsVersion: TERMS,
          termsAccepted: false,
          confidentialityVersion: CONFIDENTIALITY,
          confidentialityAccepted: false,
        },
        needsName: false,
        sessionEmailMismatch: false,
      });
      expect(JSON.stringify(response.body)).not.toContain('@');
    });

    it('RN04 - com sessão, diz se o e-mail é outro e se falta o nome', async () => {
      const { weddingId, ana } = await wedding();
      const person = await guest(null);
      const mine = await seedStaff({ weddingId, grantedByUserId: ana.userId, to: person.email });
      const other = await guest();

      expect((await read(mine.token, person.cookie).expect(200)).body).toMatchObject({
        needsName: true,
        sessionEmailMismatch: false,
      });
      expect((await read(mine.token, other.cookie).expect(200)).body.sessionEmailMismatch).toBe(
        true,
      );
    });

    it('RN04 - vencido, cancelado, usado ou inexistente: convite inválido, sem dado do casamento', async () => {
      const { weddingId, ana } = await wedding();
      const person = await guest();
      const expired = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        expiresAt: new Date(Date.now() - 1000),
      });
      const cancelled = await seedStaff({ weddingId, grantedByUserId: ana.userId });
      await remove(ana.cookie, weddingId, cancelled.id).expect(204);
      const used = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        to: person.email,
        userId: person.userId,
      });

      for (const [token, reason] of [
        [expired.token, 'expired'],
        [cancelled.token, 'revoked'],
        [used.token, 'used'],
        ['token-que-nao-existe', 'used'],
      ] as const) {
        const response = await read(token).expect(410);
        expect(response.body).toEqual({
          statusCode: 410,
          error: 'INVITATION_INVALID',
          message: expect.any(String),
          reason,
        });
        await accept(token, person.cookie, both).expect(410);
      }
    });

    it('RN04 - 20 links inválidos num minuto travam o IP; o convite bom não conta', async () => {
      const { weddingId, ana } = await wedding();
      const good = await seedStaff({ weddingId, grantedByUserId: ana.userId });
      for (let index = 0; index < 25; index += 1) await read(good.token).expect(200);
      for (let index = 0; index < 20; index += 1) await read(`nada-${index}`).expect(410);

      const blocked = await read(good.token).expect(429);

      expect(blocked.body.error).toBe('RATE_LIMITED');
      limitClock = new Date(limitClock.getTime() + 60_000);
      await read(good.token).expect(200);
    });
  });

  describe('Aceitar (RN04)', () => {
    async function invited(name: string | null = 'Carla Souza') {
      const w = await wedding();
      const person = await guest(name);
      const staff = await seedStaff({
        weddingId: w.weddingId,
        grantedByUserId: w.ana.userId,
        to: person.email,
      });
      return { ...w, person, staff };
    }

    it('RN04 e RN01 - marca os dois textos: grava versões e hora, sem criar vínculo nem perfil', async () => {
      const { weddingId, person, staff } = await invited();

      const response = await accept(staff.token, person.cookie, both).expect(200);

      expect(response.body).toEqual({
        weddingId,
        window: { start: expect.any(String), end: expect.any(String) },
      });
      expect(await row(staff.id)).toMatchObject({ status: 'accepted', userId: person.userId });
      const user = await db.user.findUniqueOrThrow({ where: { id: person.userId } });
      expect(user).toMatchObject({
        termsVersion: TERMS,
        eventStaffTermsVersion: CONFIDENTIALITY,
      });
      expect(user.termsAcceptedAt).not.toBeNull();
      expect(user.eventStaffTermsAcceptedAt).not.toBeNull();
      expect(await db.membership.count({ where: { userId: person.userId } })).toBe(0);
      expect(await db.referrer.count({ where: { userId: person.userId } })).toBe(0);
      const [log] = await logs(weddingId);
      expect(log).toMatchObject({
        action: 'event_staff.accepted',
        actorUserId: person.userId,
        entityId: staff.id,
        data: {
          termsVersion: TERMS,
          confidentialityVersion: CONFIDENTIALITY,
          actorRole: 'event_staff',
        },
      });
      await accept(staff.token, person.cookie, both).expect(410);
    });

    it('RN13 e decisão 467(1) - o aceite novo encerra o acesso anterior da mesma pessoa, com o motivo e a linha no log', async () => {
      const { weddingId, ana, person, staff } = await invited();
      // O acesso antigo, com o e-mail que a pessoa usava antes.
      const old = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        userId: person.userId,
      });
      const elsewhere = await wedding();
      const other = await seedStaff({
        weddingId: elsewhere.weddingId,
        grantedByUserId: elsewhere.ana.userId,
        userId: person.userId,
      });

      await accept(staff.token, person.cookie, both).expect(200);

      expect(await row(old.id)).toMatchObject({ revokedReason: 'replaced_by_new_invite' });
      expect((await row(old.id)).revokedAt).not.toBeNull();
      expect(await row(staff.id)).toMatchObject({ status: 'accepted', revokedAt: null });
      // Nos outros casamentos nada muda.
      expect((await row(other.id)).revokedAt).toBeNull();
      const written = await logs(weddingId);
      expect(written).toHaveLength(2);
      expect(written).toContainEqual(
        expect.objectContaining({
          action: 'event_staff.revoked',
          actorUserId: person.userId,
          entityId: old.id,
          data: { reason: 'replaced_by_new_invite', actorRole: 'event_staff' },
        }),
      );
      expect(await logs(elsewhere.weddingId)).toEqual([]);
    });

    it.each([
      [{}, ['termsVersion', 'confidentialityVersion']],
      [{ termsVersion: TERMS }, ['confidentialityVersion']],
      [{ confidentialityVersion: CONFIDENTIALITY }, ['termsVersion']],
    ])('RN04 - sem marcar (%j) o aceite é recusado e nada é gravado', async (body, missing) => {
      const { person, staff } = await invited();

      const refused = await accept(staff.token, person.cookie, body).expect(400);

      for (const path of missing) expect(JSON.stringify(refused.body)).toContain(path);
      expect((await row(staff.id)).status).toBe('pending');
      const user = await db.user.findUniqueOrThrow({ where: { id: person.userId } });
      expect(user.eventStaffTermsVersion).toBeNull();
    });

    it.each(['name', 'termsVersion', 'confidentialityVersion'])(
      'RN04 - %s nulo é 400',
      async (field) => {
        const { person, staff } = await invited();
        await accept(staff.token, person.cookie, { ...both, [field]: null }).expect(400);
      },
    );

    it('RN04 - com outro e-mail recusa e mostra o convidado mascarado (410(6), 459(5))', async () => {
      const { staff } = await invited();
      const other = await guest();

      const refused = await accept(staff.token, other.cookie, both).expect(403);

      expect(refused.body).toMatchObject({
        error: 'EVENT_STAFF_EMAIL_MISMATCH',
        emailMasked: 'a***@kore.local',
      });
      expect(JSON.stringify(refused.body)).not.toContain(staff.email);
      expect((await row(staff.id)).status).toBe('pending');
    });

    it('RN04 - a conta sem nome precisa informar o nome', async () => {
      const { person, staff } = await invited(null);

      await accept(staff.token, person.cookie, both).expect(400);
      await accept(staff.token, person.cookie, { ...both, name: '  Carla  Souza ' }).expect(200);

      const user = await db.user.findUniqueOrThrow({ where: { id: person.userId } });
      expect(user.name).toBe('Carla Souza');
    });

    it('RN04 e decisão 481(1) - nome com byte nulo é 400 e nada é gravado', async () => {
      const { person, staff } = await invited(null);

      const refused = await accept(staff.token, person.cookie, {
        ...both,
        name: 'a\u0000b',
      }).expect(400);

      expect(JSON.stringify(refused.body)).toContain('name');
      expect((await row(staff.id)).status).toBe('pending');
      const user = await db.user.findUniqueOrThrow({ where: { id: person.userId } });
      expect(user.name).toBeNull();
    });

    it('RN04 - cada texto é aceito uma vez por versão', async () => {
      const first = await invited();
      await accept(first.staff.token, first.person.cookie, both).expect(200);
      const second = await wedding();
      const again = await seedStaff({
        weddingId: second.weddingId,
        grantedByUserId: second.ana.userId,
        to: first.person.email,
      });

      expect((await read(again.token, first.person.cookie).expect(200)).body.terms).toMatchObject({
        termsAccepted: true,
        confidentialityAccepted: true,
      });
      await accept(again.token, first.person.cookie, {}).expect(200);
    });

    it('RN04 (407(4)) - a versão nova é pedida só no próximo aceite', async () => {
      const { person, staff } = await invited();
      await db.user.update({
        where: { id: person.userId },
        data: { termsVersion: TERMS, eventStaffTermsVersion: '2025-01' },
      });

      for (const body of [{}, { confidentialityVersion: '2025-01' }]) {
        const refused = await accept(staff.token, person.cookie, body).expect(409);
        expect(refused.body.error).toBe('TERMS_VERSION_OUTDATED');
      }
      await accept(staff.token, person.cookie, {
        confidentialityVersion: CONFIDENTIALITY,
      }).expect(200);
    });

    it('RN04 - quem já tem vínculo no casamento não vira equipe dele', async () => {
      const { weddingId, ana, juliana } = await wedding();
      // O e-mail de acesso dela passou a ser o convidado depois do convite.
      const staff = await seedStaff({ weddingId, grantedByUserId: ana.userId, to: juliana.email });

      const refused = await accept(staff.token, juliana.cookie, both).expect(409);

      expect(refused.body.error).toBe('ALREADY_MEMBER');
      expect((await row(staff.id)).status).toBe('pending');
    });

    it('RN04 - dois aceites juntos: um vale', async () => {
      const { person, staff } = await invited();

      const answers = await Promise.all(
        [1, 2, 3, 4].map(() => accept(staff.token, person.cookie, both)),
      );

      expect(answers.map(({ status }) => status).sort()).toEqual([200, 410, 410, 410]);
    });
  });

  describe('Tirar o acesso (RN09, RN10)', () => {
    async function accepted(weddingId: string, grantedByUserId: string) {
      const person = await guest();
      const staff = await seedStaff({
        weddingId,
        grantedByUserId,
        to: person.email,
        userId: person.userId,
      });
      return { person, staff };
    }

    it('RN09 - qualquer um do casamento remove, mesmo com a trava de 48 h da troca de e-mail', async () => {
      const { weddingId, ana, juliana } = await wedding();
      const { staff } = await accepted(weddingId, ana.userId);
      await db.user.update({
        where: { id: juliana.userId },
        data: { accessEmailChangedAt: new Date() },
      });

      await remove(juliana.cookie, weddingId, staff.id).expect(204);

      expect(await row(staff.id)).toMatchObject({ revokedReason: null });
      expect((await row(staff.id)).revokedAt).not.toBeNull();
      expect((await list(ana.cookie, weddingId)).data).toEqual([]);
      expect((await logs(weddingId)).map(({ action, data }) => ({ action, data }))).toEqual([
        { action: 'event_staff.removed', data: null },
      ]);
      await remove(ana.cookie, weddingId, staff.id).expect(404);
    });

    it('RN09 e Backoffice RN11 - cancelar o convite pendente diz no log que era um convite', async () => {
      const { weddingId, ana } = await wedding();
      const pending = await seedStaff({ weddingId, grantedByUserId: ana.userId });

      await remove(ana.cookie, weddingId, pending.id).expect(204);

      expect((await logs(weddingId)).map(({ action, data }) => ({ action, data }))).toEqual([
        { action: 'event_staff.removed', data: { pending: true } },
      ]);
    });

    it('RN09 - o acesso de outro casamento não é alcançado', async () => {
      const mine = await wedding();
      const other = await wedding();
      const { staff } = await accepted(other.weddingId, other.ana.userId);

      await remove(mine.ana.cookie, mine.weddingId, staff.id).expect(404);

      expect((await row(staff.id)).revokedAt).toBeNull();
    });

    const membershipOf = async (weddingId: string, userId: string) =>
      (await db.membership.findFirstOrThrow({ where: { weddingId, userId, removedAt: null } })).id;

    it.each(['removida pelo casal', 'que sai'])(
      'RN10 - a colaboradora %s leva quem ela convidou; o convidado pelo casal fica',
      async (how) => {
        const { weddingId, ana, juliana } = await wedding();
        const hers = await accepted(weddingId, juliana.userId);
        const herPending = await seedStaff({ weddingId, grantedByUserId: juliana.userId });
        const anas = await accepted(weddingId, ana.userId);
        const id = await membershipOf(weddingId, juliana.userId);

        const actor = how === 'que sai' ? juliana : ana;
        await send('delete', `/v1/weddings/${weddingId}/memberships/${id}`, actor.cookie).expect(
          204,
        );

        for (const fallen of [hers.staff.id, herPending.id])
          expect(await row(fallen)).toMatchObject({ revokedReason: 'collaborator_left' });
        expect((await row(anas.staff.id)).revokedAt).toBeNull();
        const revoked = await logs(weddingId);
        expect(revoked.map(({ action, data }) => [action, data])).toEqual([
          ['event_staff.revoked', { reason: 'collaborator_left' }],
          ['event_staff.revoked', { reason: 'collaborator_left' }],
        ]);
      },
    );

    it('RN10 - a pessoa dona sai e a equipe dela continua', async () => {
      const { weddingId, ana } = await wedding();
      const marcos = await signedInUser({ app, name: 'Marcos Lima' });
      await db.membership.create({ data: { weddingId, userId: marcos.userId, role: 'owner' } });
      const his = await accepted(weddingId, marcos.userId);
      const id = await membershipOf(weddingId, marcos.userId);

      await send('delete', `/v1/weddings/${weddingId}/memberships/${id}`, marcos.cookie).expect(
        204,
      );

      expect((await row(his.staff.id)).revokedAt).toBeNull();
      expect((await list(ana.cookie, weddingId)).data).toHaveLength(1);
    });

    it.each([
      ['colaboradora', 'planner'],
      ['pessoa dona', 'partner'],
    ] as const)(
      'RN04 - quem aceita ser %s do mesmo casamento deixa de ser equipe',
      async (_, kind) => {
        const ana = await signedInUser({ app, name: 'Ana Beatriz' });
        const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
        const elsewhere = await wedding();
        const { person, staff } = await accepted(weddingId, ana.userId);
        const other = await seedStaff({
          weddingId: elsewhere.weddingId,
          grantedByUserId: elsewhere.ana.userId,
          to: person.email,
          userId: person.userId,
        });
        const invitation = await seedInvitation({
          db,
          weddingId,
          kind,
          email: person.email,
          invitedByUserId: ana.userId,
        });

        await send('post', `/v1/access-invitations/${invitation.token}/accept`, person.cookie, {
          name: 'Carla Souza',
          ...(kind === 'partner' ? { myTitle: 'bride' } : {}),
        }).expect(200);

        expect(await row(staff.id)).toMatchObject({ revokedReason: 'became_member' });
        // Nos outros casamentos ela continua na equipe.
        expect((await row(other.id)).revokedAt).toBeNull();
        expect((await logs(weddingId)).map(({ data }) => data)).toEqual([
          { reason: 'became_member' },
        ]);
        expect(
          await db.membership.findFirstOrThrow({ where: { weddingId, userId: person.userId } }),
        ).toMatchObject({ role: kind === 'partner' ? 'owner' : 'collaborator' });
      },
    );
  });

  it('o e-mail de convite não sai quando o pedido é recusado', async () => {
    const { weddingId, ana } = await wedding(-10);
    const to = email();

    await invite(ana.cookie, weddingId, to).expect(409);

    expect(await inbox({ to })).toEqual([]);
  });
});
