import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { seedWedding } from '../support/factories/weddings';

const DENIED = /permission denied/;
const DAY = 24 * 60 * 60_000;

/**
 * O contexto do casamento da equipe, recriado com o slug, direto no SQL com o
 * usuário real da API (decisões 417(2) e 459(4)).
 */
describe('Migration da F9, slug no contexto da equipe (banco real, usuário kore_api; ADR-40)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let api: Client;
  let carla: string;
  let weddingId: string;
  let otherWeddingId: string;
  let slug: string | null;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    api = new Client({ connectionString: process.env.DATABASE_URL });
    await api.connect();
    const user = async (name: string) =>
      (await db.user.create({ data: { email: `${randomUUID()}@kore.local`, name } })).id;
    const ana = await user('Ana Moreira');
    carla = await user('Carla Nunes');
    ({ weddingId } = await seedWedding({ db, ownerId: ana }));
    ({ weddingId: otherWeddingId } = await seedWedding({ db, ownerId: ana }));
    const today = new Date(`${new Date(Date.now()).toISOString().slice(0, 10)}T00:00:00Z`);
    for (const id of [weddingId, otherWeddingId])
      await db.wedding.update({ where: { id }, data: { eventDate: today } });
    ({ slug } = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } }));
    await db.eventStaffAccess.create({
      data: {
        weddingId,
        userId: carla,
        email: `${randomUUID()}@kore.local`,
        grantedByUserId: ana,
        tokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + DAY),
        status: 'accepted',
        acceptedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await api?.end();
    await app?.close();
  });

  async function context({
    userId,
    wedding,
    role = 'kore_event_staff',
  }: {
    userId: string;
    wedding: string;
    role?: 'kore_event_staff' | 'kore_support' | 'kore_app';
  }) {
    await api.query('BEGIN');
    try {
      await api.query(
        "SELECT set_config('app.user_id', $1, true), set_config('app.wedding_id', $2, true)",
        [userId, wedding],
      );
      await api.query(`SET LOCAL ROLE ${role}`);
      const { rows } = await api.query<{ c: { slug: string } | null }>(
        'SELECT event_staff_context() AS c',
      );
      return rows[0]?.c;
    } finally {
      await api.query('ROLLBACK');
    }
  }

  it('459(4) - a equipe com acesso válido recebe o slug do casamento', async () => {
    expect(slug).toEqual(expect.any(String));
    expect(await context({ userId: carla, wedding: weddingId })).toMatchObject({ slug });
  });

  it('417(2) - sem acesso a este casamento, nulo', async () => {
    expect(await context({ userId: carla, wedding: otherWeddingId })).toBeNull();
    expect(await context({ userId: randomUUID(), wedding: weddingId })).toBeNull();
  });

  it.each(['kore_app', 'kore_support'] as const)(
    '417(7) - o %s não chama a função',
    async (role) => {
      await expect(context({ userId: carla, wedding: weddingId, role })).rejects.toThrow(DENIED);
    },
  );
});
