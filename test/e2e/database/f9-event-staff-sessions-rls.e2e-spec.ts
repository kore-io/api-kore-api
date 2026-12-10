import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';

const DENIED = /permission denied/;

/**
 * As funções dos acessos da própria pessoa direto no SQL, com o usuário real da
 * API (Equipe do evento RN05 e RN08; decisões 417(7) e 461).
 */
describe('Migration da F9, sessão da equipe (banco real, usuário kore_api; ADR-40)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let api: Client;
  let ana: string;
  let carla: string; // só equipe
  let davi: string; // equipe e dono de outro casamento
  let bruno: string; // equipe e cerimonialista
  let weddingId: string;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    api = new Client({ connectionString: process.env.DATABASE_URL });
    await api.connect();
    const user = async (name: string) =>
      (await db.user.create({ data: { email: `${randomUUID()}@kore.local`, name } })).id;
    ana = await user('Ana Moreira');
    carla = await user('Carla Nunes');
    davi = await user('Davi Rocha');
    bruno = (await seedReferrer({ db, kind: 'planner', name: 'Bruno Reis' })).userId;
    ({ weddingId } = await seedWedding({ db, ownerId: ana }));
    await seedWedding({ db, ownerId: davi });
    for (const userId of [carla, davi, bruno])
      await db.eventStaffAccess.create({
        data: {
          weddingId,
          userId,
          email: `${randomUUID()}@kore.local`,
          grantedByUserId: ana,
          tokenHash: randomUUID(),
          expiresAt: new Date(),
          status: 'accepted',
          acceptedAt: new Date(),
        },
      });
  });

  afterAll(async () => {
    await api?.end();
    await app?.close();
  });

  async function as<T>(
    { userId, role }: { userId?: string; role?: 'kore_event_staff' | 'kore_support' },
    work: () => Promise<T>,
  ): Promise<T> {
    await api.query('BEGIN');
    try {
      if (userId) await api.query("SELECT set_config('app.user_id', $1, true)", [userId]);
      if (role) await api.query(`SET LOCAL ROLE ${role}`);
      return await work();
    } finally {
      await api.query('ROLLBACK');
    }
  }

  const mine = async () =>
    (await api.query<{ a: { weddingId: string }[] }>('SELECT event_staff_my_accesses() AS a'))
      .rows[0]?.a;
  const history = async (userId: string) =>
    (await api.query<{ h: unknown[] | null }>('SELECT event_staff_only_history($1) AS h', [userId]))
      .rows[0]?.h;

  it('RN07 - cada pessoa recebe só os próprios acessos; sem usuário, nenhum', async () => {
    expect(await as({ userId: carla }, mine)).toEqual([expect.objectContaining({ weddingId })]);
    expect(await as({ userId: ana }, mine)).toEqual([]);
    expect(await as({}, mine)).toEqual([]);
  });

  it('RN05 - o histórico só sai para quem é só equipe', async () => {
    expect(await as({}, () => history(carla))).toHaveLength(1);
    expect(await as({}, () => history(davi))).toBeNull();
    expect(await as({}, () => history(bruno))).toBeNull();
    expect(await as({}, () => history(ana))).toBeNull();
  });

  describe.each(['kore_event_staff', 'kore_support'] as const)('o papel %s', (role) => {
    it.each<[string, () => Promise<unknown>]>([
      ['os acessos', mine],
      ['o histórico', () => history(carla)],
    ])('RN08 - não chama a função que lê %s', async (_, call) => {
      await expect(as({ userId: carla, role }, call)).rejects.toThrow(DENIED);
    });
  });
});
