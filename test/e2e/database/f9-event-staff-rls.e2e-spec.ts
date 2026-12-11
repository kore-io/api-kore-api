import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { seedWedding } from '../support/factories/weddings';

const RLS = /row-level security/;
const DENIED = /permission denied/;

/**
 * Migration do convite da equipe do evento direto no SQL, com o usuário real da
 * API (kore_api): a segunda barreira do aceite (Equipe do evento RN04, RN08 e
 * RN11) e a contagem dos envios (RN03; decisão 417(4) e (7); ADR-40). Cada caso
 * numa transação desfeita; o cenário é gravado pelo kore_backoffice.
 */
describe('Migration da F9, convite da equipe (banco real, usuário kore_api; ADR-40)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let api: Client;
  let ana: { id: string; email: string }; // dona
  let juliana: { id: string; email: string }; // colaboradora, quem convidou
  let carla: { id: string; email: string }; // convidada
  let bruno: { id: string; email: string }; // dono de outro casamento
  let weddingId: string;
  let otherWeddingId: string;
  const tokenHash = randomUUID();

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    api = new Client({ connectionString: process.env.DATABASE_URL });
    await api.connect();
    const user = (name: string) =>
      db.user.create({ data: { email: `${randomUUID()}@kore.local`, name } }) as Promise<{
        id: string;
        email: string;
      }>;
    ana = await user('Ana Moreira');
    juliana = await user('Juliana Prado');
    carla = await user('Carla Nunes');
    bruno = await user('Bruno Reis');
    ({ weddingId } = await seedWedding({ db, ownerId: ana.id, collaboratorIds: [juliana.id] }));
    ({ weddingId: otherWeddingId } = await seedWedding({ db, ownerId: bruno.id }));
    await db.eventStaffAccess.create({
      data: {
        weddingId,
        email: carla.email,
        grantedByUserId: juliana.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    await db.eventStaffInviteSend.create({
      data: { id: uuidV7(), weddingId, senderUserId: juliana.id },
    });
  });

  afterAll(async () => {
    await api?.end();
    await app?.close();
  });

  /** Uma transação desfeita, com as variáveis e, se pedido, outro papel. */
  async function as<T>(
    { userId, role }: { userId?: string; role?: 'kore_event_staff' | 'kore_support' },
    work: () => Promise<T>,
  ): Promise<T> {
    await api.query('BEGIN');
    try {
      if (userId) await api.query("SELECT set_config('app.user_id', $1, true)", [userId]);
      await api.query("SELECT set_config('app.wedding_id', $1, true)", [weddingId]);
      if (role) await api.query(`SET LOCAL ROLE ${role}`);
      return await work();
    } finally {
      await api.query('ROLLBACK');
    }
  }

  const accept = async () =>
    (
      await api.query<{ id: string | null }>(
        "SELECT accept_event_staff_invitation($1, now()) ->> 'id' AS id",
        [tokenHash],
      )
    ).rows[0]?.id;
  const sends = async () =>
    (await api.query<{ n: number }>('SELECT count(*)::int AS n FROM event_staff_invite_sends'))
      .rows[0]?.n;
  const send = (wedding: string, sender: string) =>
    api.query(
      'INSERT INTO event_staff_invite_sends (id, wedding_id, sender_user_id) VALUES ($1, $2, $3)',
      [uuidV7(), wedding, sender],
    );

  describe('accept_event_staff_invitation', () => {
    it('RN04 - a pessoa do e-mail convidado aceita', async () => {
      expect(await as({ userId: carla.id }, accept)).toEqual(expect.any(String));
    });

    it('RN04 - com outro e-mail devolve nulo', async () => {
      expect(await as({ userId: bruno.id }, accept)).toBeNull();
    });

    it('RN04 - sem usuário devolve nulo', async () => {
      expect(await as({}, accept)).toBeNull();
    });

    it.each([
      ['bloqueado', { blockedAt: new Date() }],
      ['com a exclusão agendada', { deletionScheduledFor: new Date(Date.now() + 86_400_000) }],
    ])('RN11 - com o casamento %s devolve nulo', async (_, data) => {
      await db.wedding.update({ where: { id: weddingId }, data });
      try {
        expect(await as({ userId: carla.id }, accept)).toBeNull();
      } finally {
        await db.wedding.update({
          where: { id: weddingId },
          data: { blockedAt: null, deletionScheduledFor: null },
        });
      }
    });
  });

  describe.each(['kore_event_staff', 'kore_support'] as const)('o papel %s', (role) => {
    it.each<[string, () => Promise<unknown>]>([
      [
        'o convite pelo token',
        () => api.query('SELECT event_staff_invitation_by_token($1)', ['x']),
      ],
      ['o aceite', accept],
      ['a leitura dos envios', sends],
      ['a gravação de um envio', () => send(weddingId, carla.id)],
    ])('RN08 - não tem %s', async (_, call) => {
      await expect(as({ userId: carla.id, role }, call)).rejects.toThrow(DENIED);
    });
  });

  describe('event_staff_invite_sends', () => {
    it('RN03 - cada pessoa lê só os próprios envios', async () => {
      expect(await as({ userId: juliana.id }, sends)).toBe(1);
      expect(await as({ userId: ana.id }, sends)).toBe(0);
      expect(await as({ userId: bruno.id }, sends)).toBe(0);
      expect(await as({}, sends)).toBe(0);
    });

    it('RN03 - grava o envio no próprio nome, no casamento dela', async () => {
      await expect(as({ userId: ana.id }, () => send(weddingId, ana.id))).resolves.toBeDefined();
    });

    it.each([
      ['no nome de outra pessoa', () => send(weddingId, juliana.id)],
      ['num casamento alheio', () => send(otherWeddingId, ana.id)],
    ])('RN03 - não grava %s', async (_, call) => {
      await expect(as({ userId: ana.id }, call)).rejects.toThrow(RLS);
    });

    it.each([
      'UPDATE event_staff_invite_sends SET created_at = now()',
      'DELETE FROM event_staff_invite_sends',
    ])('RN03 - a contagem não se apaga: %s', async (sql) => {
      await expect(as({ userId: juliana.id }, () => api.query(sql))).rejects.toThrow(DENIED);
    });
  });

  describe('application_logs (decisão 481(3))', () => {
    const record = ({ wedding, actor }: { wedding: string | null; actor: string | null }) =>
      api.query(
        `INSERT INTO application_logs (id, wedding_id, actor_kind, actor_user_id, action)
         VALUES ($1, $2, $3, $4, 'check_in.arrived')`,
        [uuidV7(), wedding, actor ? 'user' : 'system', actor],
      );
    const asStaff = (entry: Parameters<typeof record>[0], userId?: string) =>
      as({ userId, role: 'kore_event_staff' }, () => record(entry));

    it('RN15 - a equipe grava o log do casamento da transação, no próprio nome', async () => {
      await expect(
        asStaff({ wedding: weddingId, actor: carla.id }, carla.id),
      ).resolves.toMatchObject({ rowCount: 1 });
    });

    it.each<[string, () => { wedding: string | null; actor: string | null }]>([
      ['de outro casamento', () => ({ wedding: otherWeddingId, actor: carla.id })],
      ['sem casamento', () => ({ wedding: null, actor: carla.id })],
      ['no nome de outra pessoa', () => ({ wedding: weddingId, actor: ana.id })],
      ['sem pessoa, como o sistema', () => ({ wedding: weddingId, actor: null })],
    ])('RN08 - a equipe não grava log %s', async (_, entry) => {
      await expect(asStaff(entry(), carla.id)).rejects.toThrow(RLS);
    });

    it('RN08 - a equipe sem usuário na transação não grava log', async () => {
      await expect(asStaff({ wedding: weddingId, actor: carla.id })).rejects.toThrow(RLS);
    });

    it.each<[string, () => { wedding: string | null; actor: string | null }]>([
      ['de outro casamento', () => ({ wedding: otherWeddingId, actor: ana.id })],
      ['sem casamento, como o sistema', () => ({ wedding: null, actor: null })],
    ])('a API fora do papel da equipe segue gravando o log %s', async (_, entry) => {
      await expect(as({ userId: ana.id }, () => record(entry()))).resolves.toMatchObject({
        rowCount: 1,
      });
    });
  });
});
