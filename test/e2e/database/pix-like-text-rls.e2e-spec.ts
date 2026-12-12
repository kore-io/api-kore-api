import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { seedEmailChange } from '../support/factories/email-changes';
import { createTestApp } from '../support/harness/create-test-app';
import { seedWedding } from '../support/factories/weddings';

const DAY = 24 * 60 * 60_000;

/**
 * Direto no SQL, como o kore_app (Agradecimento RN11 e RN12; Conta RN21; decisão
 * 484(17)): a quem o aviso do texto pode ir, a reabertura só do próprio casamento
 * em pós-evento e o link da exportação só da pessoa da sessão.
 */
describe('RLS e funções do aviso de texto, da reabertura e da exportação (banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let api: Client;
  let owner: Client;
  let ana: string; // dona
  let marcos: string; // dono
  let juliana: string; // colaboradora
  let stranger: string;
  let weddingId: string;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    const user = async () =>
      (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
    [ana, marcos, juliana, stranger] = [await user(), await user(), await user(), await user()];
    weddingId = (await seedWedding({ db, ownerId: ana, collaboratorIds: [juliana] })).weddingId;
    await db.membership.create({ data: { weddingId, userId: marcos, role: 'owner' } });
    api = new Client({ connectionString: process.env.DATABASE_URL });
    await api.connect();
    owner = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await owner.connect();
  });

  afterAll(async () => {
    await api?.end();
    await owner?.end();
    await app?.close();
  });

  /** Uma transação desfeita, com a pessoa (e o casamento) como o app os põe. */
  async function as<T>(userId: string, work: () => Promise<T>, wedding?: string): Promise<T> {
    await api.query('BEGIN');
    try {
      await api.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
      if (wedding) await api.query(`SELECT set_config('app.wedding_id', $1, true)`, [wedding]);
      return await work();
    } finally {
      await api.query('ROLLBACK');
    }
  }
  const notice = (recipient: string, kind = 'pix_like_text') =>
    api.query(
      `INSERT INTO pix_key_notices (id, wedding_id, recipient_user_id, kind, message_encrypted)
       VALUES ($1, $2, $3, $4, 'cifrado')`,
      [uuidV7(), weddingId, recipient, kind],
    );
  const newUser = async () =>
    (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
  /** Quem foi dona do casamento e saiu. */
  const formerOwner = async () => {
    const userId = await newUser();
    await db.membership.create({
      data: { weddingId, userId, role: 'owner', removedAt: new Date() },
    });
    return userId;
  };
  const RLS = { code: '42501' };

  describe('RN11 - o destinatário do aviso (484(17))', () => {
    it('RN11 - a cerimonialista grava o aviso a um dono', async () => {
      await as(juliana, () => expect(notice(marcos)).resolves.toBeDefined(), weddingId);
    });

    it.each([
      ['a alguém de fora', () => stranger],
      ['a ela mesma, sem troca de e-mail', () => juliana],
    ])('RN11 - a cerimonialista não grava o aviso %s', async (_, recipient) => {
      await as(juliana, () => expect(notice(recipient())).rejects.toMatchObject(RLS), weddingId);
    });

    it('RN11 - a cerimonialista não grava o aviso a quem já não é dona', async () => {
      const former = await formerOwner();
      await as(juliana, () => expect(notice(former)).rejects.toMatchObject(RLS), weddingId);
    });

    it.each([
      ['cancelado', { canceledAt: new Date() }],
      ['vencido', { expiresIn: -DAY }],
    ])('RN11 - com o Cancelar %s, a linha da própria conta não passa', async (_, change) => {
      const userId = await newUser();
      await db.membership.create({ data: { weddingId, userId, role: 'collaborator' } });
      await seedEmailChange({ owner, userId, ...change });

      await as(userId, () => expect(notice(userId)).rejects.toMatchObject(RLS), weddingId);
    });

    it.each(['pix_like_text', 'change_requested'])(
      'decisão 487 - a dona grava o aviso %s a um dono, e a ninguém mais',
      async (kind) => {
        await as(ana, () => expect(notice(marcos, kind)).resolves.toBeDefined(), weddingId);
        await as(ana, () => expect(notice(ana, kind)).resolves.toBeDefined(), weddingId);
        for (const recipient of [stranger, juliana, await formerOwner()])
          await as(
            ana,
            () => expect(notice(recipient, kind)).rejects.toMatchObject(RLS),
            weddingId,
          );
      },
    );

    it('RN11 - com o Cancelar valendo, a linha da própria conta passa (a cópia ao antigo)', async () => {
      const userId = await newUser();
      await db.membership.create({ data: { weddingId, userId, role: 'collaborator' } });
      await seedEmailChange({ owner, userId });

      await as(userId, () => expect(notice(userId)).resolves.toBeDefined(), weddingId);
      await as(userId, () => expect(notice(stranger)).rejects.toMatchObject(RLS), weddingId);
    });
  });

  describe('RN12 - reopen_wedding_after_date_change', () => {
    const reopen = async (userId: string) =>
      as(userId, async () => {
        const { rows } = await api.query(
          `SELECT reopen_wedding_after_date_change($1, current_date, now()) AS result`,
          [weddingId],
        );
        return (rows[0] as { result: unknown }).result;
      });
    const set = (status: 'post_event' | 'grace') =>
      db.wedding.update({
        where: { id: weddingId },
        data: {
          status,
          eventDate: new Date(Date.now() + 10 * DAY),
          graceUntil: status === 'grace' ? new Date(Date.now() + 10 * DAY) : null,
        },
      });

    it('RN12 - reabre o casamento de quem tem vínculo, e não o alheio', async () => {
      await set('post_event');
      expect(await reopen(stranger)).toBeNull();
      expect(await reopen(ana)).toEqual({ clearedRsvpDeadline: null });
    });

    it('RN12 - em carência não reabre', async () => {
      await set('grace');
      expect(await reopen(ana)).toBeNull();
    });
  });

  describe('Conta RN21 - data_export_open lê a pessoa da sessão', () => {
    it('RN21 - o mesmo link é ok para quem pediu e não existe para outra sessão', async () => {
      const tokenHash = randomUUID();
      await owner.query(
        `INSERT INTO data_export_requests (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, now() + interval '1 day')`,
        [uuidV7(), ana, tokenHash],
      );
      const open = (userId: string) =>
        as(userId, async () => {
          const { rows } = await api.query(`SELECT data_export_open($1, now()) AS result`, [
            tokenHash,
          ]);
          return (rows[0] as { result: string }).result;
        });

      expect(await open(ana)).toBe('ok');
      expect(await open(marcos)).toBe('not_found');
      expect(await open('')).toBe('not_found');
    });
  });
});
