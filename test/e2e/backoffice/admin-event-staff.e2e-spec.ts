import { INestApplication } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';
import { markAccountDeleted } from '../support/factories/deleted-accounts';

const APP_ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60_000;
const hash = (token: string) => createHash('sha256').update(token).digest('base64url');

/** A equipe do evento no Backoffice (Equipe do evento RN15; decisões 406(13) e 410(4)). */
describe('Backoffice: equipe do evento (banco real)', () => {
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
  const general = async (cookie: string, weddingId: string) =>
    (await get(cookie, `/weddings/${weddingId}`).expect(200)).body.general as {
      eventStaff: Record<string, unknown>[];
    };

  /** O casamento de Ana em 14/11/2099, no fuso de Manaus. */
  async function wedding() {
    const ana = await signedInUser({ app, name: 'Ana Beatriz' });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await db.wedding.update({
      where: { id: weddingId },
      data: { eventDate: new Date('2099-11-14T00:00:00Z'), timezone: 'America/Manaus' },
    });
    return { weddingId, ana };
  }

  /** Um acesso direto no banco; com `userId`, já aceito. */
  async function seedStaff({
    weddingId,
    grantedByUserId,
    email = `${randomUUID()}@exemplo.kore.local`,
    userId,
    ...data
  }: {
    weddingId: string;
    grantedByUserId: string;
    email?: string;
    userId?: string;
    expiresAt?: Date;
    revokedAt?: Date;
    revokedReason?: 'collaborator_left';
  }) {
    const token = randomBytes(32).toString('base64url');
    const { id } = await db.eventStaffAccess.create({
      data: {
        weddingId,
        email,
        grantedByUserId,
        tokenHash: hash(token),
        expiresAt: new Date(Date.now() + 30 * DAY),
        ...(userId ? { userId, status: 'accepted', acceptedAt: new Date() } : {}),
        ...data,
      },
    });
    return { id, token };
  }

  it.each(['admin', 'support'] as const)(
    'RN15 - o %s vê os aceitos e os pendentes, com o e-mail mascarado, a janela e quem convidou',
    async (role) => {
      const staff = await staffUser({ app, role });
      const { weddingId, ana } = await wedding();
      const carla = await signedInUser({ app, name: 'Carla Souza' });
      const accepted = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        email: `carla.${randomUUID()}@exemplo.kore.local`,
        userId: carla.userId,
      });
      const pending = await seedStaff({
        weddingId,
        grantedByUserId: ana.userId,
        email: `bruno.${randomUUID()}@exemplo.kore.local`,
      });

      const response = await get(staff.cookie, `/weddings/${weddingId}`).expect(200);

      const window = {
        windowStart: '2099-11-13T04:00:00.000Z',
        windowEnd: '2099-11-15T16:00:00.000Z',
        timezone: 'America/Manaus',
        invitedBy: 'Ana Beatriz',
        invitedByAccountDeleted: false,
      };
      expect(response.body.general.eventStaff).toEqual([
        {
          id: accepted.id,
          name: 'Carla Souza',
          emailMasked: 'car***@exemplo.kore.local',
          situation: 'accepted',
          ...window,
        },
        {
          id: pending.id,
          name: null,
          emailMasked: 'bru***@exemplo.kore.local',
          situation: 'pending',
          ...window,
        },
      ]);
      expect(JSON.stringify(response.body.general.eventStaff)).not.toMatch(/carla\.|bruno\./);
    },
  );

  it('RN15 - o removido, o que caiu, o convite vencido e a equipe de outro casamento ficam fora', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { weddingId, ana } = await wedding();
    const other = await wedding();
    const by = { weddingId, grantedByUserId: ana.userId };
    const person = async () => (await signedInUser({ app })).userId;
    await seedStaff({ ...by, userId: await person(), revokedAt: new Date() });
    await seedStaff({ ...by, revokedAt: new Date(), revokedReason: 'collaborator_left' });
    await seedStaff({ ...by, expiresAt: new Date(Date.now() - 1000) });
    await seedStaff({ weddingId: other.weddingId, grantedByUserId: other.ana.userId });

    expect((await general(admin.cookie, weddingId)).eventStaff).toEqual([]);
  });

  it('RN15 - no casamento sem data a janela vem nula', async () => {
    const admin = await staffUser({ app, role: 'admin' });
    const { weddingId, ana } = await wedding();
    await db.wedding.update({ where: { id: weddingId }, data: { eventDate: null } });
    await seedStaff({ weddingId, grantedByUserId: ana.userId });

    expect((await general(admin.cookie, weddingId)).eventStaff).toEqual([
      expect.objectContaining({ windowStart: null, windowEnd: null }),
    ]);
  });

  it('RN15 e decisão 410(4) - no Log, quem agiu pela equipe sai com o papel dela, mesmo sendo cerimonialista, e o filtro Usuário a acha', async () => {
    const support = await staffUser({ app, role: 'support' });
    const { weddingId, ana } = await wedding();
    const mark = `Equipe${randomUUID().slice(0, 8)}`;
    const carla = await signedInUser({ app, name: `Carla ${mark}` });
    await db.referrer.create({
      data: { userId: carla.userId, kind: 'planner', referralCode: randomUUID(), ratePercent: 20 },
    });
    const invite = await seedStaff({
      weddingId,
      grantedByUserId: ana.userId,
      email: carla.email,
    });

    await http()
      .post(`/v1/event-staff-invitations/${invite.token}/accept`)
      .set('Cookie', carla.cookie)
      .set('Origin', APP_ORIGIN)
      .send({ termsVersion: '2026-09', confidentialityVersion: '2026-12' })
      .expect(200);

    const expected = expect.objectContaining({
      action: 'event_staff.accepted',
      actor: { name: `Carla ${mark}`, role: 'event_staff', accountDeleted: false },
    });
    const log = await get(support.cookie, '/logs', { userId: carla.userId }).expect(200);
    expect(log.body.items).toEqual([expected]);
    const tab = await get(support.cookie, `/weddings/${weddingId}`, { tab: 'log' }).expect(200);
    expect(tab.body.log.items).toContainEqual(expected);
    const actors = await get(support.cookie, '/logs/actors', { q: mark }).expect(200);
    expect(actors.body.items).toEqual([expect.objectContaining({ userId: carla.userId })]);
  });
  it('Conta RN11 - o Admin vê sem nome e com a marca quem convidou e teve a conta excluída', async () => {
    const { ana, weddingId } = await wedding();
    await seedStaff({ weddingId, grantedByUserId: ana.userId, email: 'bruno@exemplo.kore.local' });
    await markAccountDeleted({ db, userId: ana.userId });
    const admin = await staffUser({ app, role: 'admin' });

    expect((await general(admin.cookie, weddingId)).eventStaff).toEqual([
      expect.objectContaining({ invitedBy: null, invitedByAccountDeleted: true }),
    ]);
  });
});
