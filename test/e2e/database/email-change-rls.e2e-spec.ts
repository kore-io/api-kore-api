import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { seedWedding } from '../support/factories/weddings';

const DAY = 24 * 60 * 60_000;

/**
 * As tabelas e as funções da troca do próprio e-mail, direto no SQL (Conta RN03
 * e RN06; decisão 484(8)): o app só lê a própria linha, sem os hashes, e não
 * grava o e-mail; quem grava são as funções, só pelo backoffice.
 */
describe('RLS e permissões da troca de e-mail (Conta RN03 e RN06; banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let api: Client;
  let owner: Client;
  let ana: string; // trocou o e-mail
  let marcos: string; // a outra pessoa dona
  let juliana: string; // colaboradora
  let weddingId: string;
  let otherWeddingId: string;
  const newEmail = `ana.nova.${randomUUID()}@gmail.com`;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    const user = async () =>
      (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
    [ana, marcos, juliana] = [await user(), await user(), await user()];
    weddingId = (await seedWedding({ db, ownerId: ana, collaboratorIds: [juliana] })).weddingId;
    await db.membership.create({ data: { weddingId, userId: marcos, role: 'owner' } });
    otherWeddingId = (await seedWedding({ db, ownerId: marcos })).weddingId;
    await db.wedding.updateMany({
      where: { id: { in: [weddingId, otherWeddingId] } },
      data: { contactEmail: newEmail },
    });
    owner = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await owner.connect();
    await owner.query(
      `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
         changed_at, cancel_expires_at, repointed_wedding_ids)
       VALUES ($1, $2, $3, $4, $5, now(), $6, ARRAY[$7]::uuid[])`,
      [
        uuidV7(),
        ana,
        `antigo.${randomUUID()}@kore.local`,
        newEmail,
        randomUUID(),
        new Date(Date.now() + 7 * DAY),
        weddingId,
      ],
    );
    await owner.query(
      `INSERT INTO email_change_requests (id, user_id, new_email, code_hash, expires_at)
       VALUES ($1, $2, $3, 'hash', now() + interval '15 minutes')`,
      [uuidV7(), ana, newEmail],
    );
    api = new Client({ connectionString: process.env.DATABASE_URL });
    await api.connect();
  });

  afterAll(async () => {
    await api?.end();
    await owner?.end();
    await app?.close();
  });

  /** Uma transação desfeita, como o app a abre. */
  async function inTransaction<T>(
    { settings, role }: { settings: Record<string, string>; role?: 'kore_support' },
    work: () => Promise<T>,
  ): Promise<T> {
    await api.query('BEGIN');
    try {
      for (const [name, value] of Object.entries(settings))
        await api.query(`SELECT set_config($1, $2, true)`, [name, value]);
      if (role) await api.query(`SET LOCAL ROLE ${role}`);
      return await work();
    } finally {
      await api.query('ROLLBACK');
    }
  }
  const as = <T>(userId: string, work: () => Promise<T>) =>
    inTransaction({ settings: { 'app.user_id': userId } }, work);
  const rows = async (sql: string, values: unknown[] = []) =>
    (await api.query(sql, values)).rows as Record<string, unknown>[];
  const contact = (wedding: string) =>
    rows(`SELECT email FROM wedding_contact_email_change($1, now())`, [wedding]);

  it('cada pessoa só lê as próprias linhas, sem o código e sem o token', async () => {
    await as(ana, async () => {
      expect(await rows(`SELECT user_id FROM email_changes`)).toEqual([{ user_id: ana }]);
      expect(await rows(`SELECT user_id FROM email_change_requests`)).toEqual([{ user_id: ana }]);
    });
    await as(marcos, async () => {
      expect(await rows(`SELECT user_id FROM email_changes`)).toEqual([]);
      expect(await rows(`SELECT user_id FROM email_change_requests`)).toEqual([]);
    });
    for (const sql of [
      `SELECT cancel_token_hash FROM email_changes`,
      `SELECT code_hash FROM email_change_requests`,
    ])
      await as(ana, async () => {
        await expect(api.query(sql)).rejects.toThrow(/permission denied/);
      });
  });

  it('o app não grava nas tabelas da troca nem no e-mail da conta', async () => {
    for (const sql of [
      `UPDATE email_changes SET canceled_at = now()`,
      `DELETE FROM email_changes`,
      // Uma linha forjada reservaria o endereço de outra pessoa.
      `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
         changed_at, cancel_expires_at)
       VALUES (gen_random_uuid(), '${ana}', 'alheio@kore.local', 'novo@kore.local', 'x', now(),
         now() + interval '7 days')`,
      `INSERT INTO email_change_requests (id, user_id, new_email, code_hash, expires_at)
       VALUES (gen_random_uuid(), '${ana}', 'alheio@kore.local', 'x', now() + interval '15 minutes')`,
      `UPDATE email_change_requests SET consumed_at = now()`,
      `UPDATE users SET email = 'outro@kore.local'`,
    ])
      await as(ana, async () => {
        await expect(api.query(sql)).rejects.toThrow(/permission denied/);
      });
  });

  it('as funções que gravam só o backoffice executa', async () => {
    const { rows: grants } = await owner.query<{ name: string; roles: string }>(
      `SELECT p.proname AS name,
         concat_ws(',',
           CASE WHEN has_function_privilege('kore_app', p.oid, 'EXECUTE') THEN 'app' END,
           CASE WHEN has_function_privilege('kore_backoffice', p.oid, 'EXECUTE') THEN 'backoffice' END,
           CASE WHEN has_function_privilege('kore_support', p.oid, 'EXECUTE') THEN 'support' END
         ) AS roles
       FROM pg_proc p
       WHERE p.proname IN ('apply_own_email_change', 'cancel_email_change',
         'create_email_change_request', 'fail_email_change_attempt', 'email_change_cancel_until',
         'email_is_reserved', 'lock_login_email', 'wedding_contact_email_change')`,
    );
    expect(Object.fromEntries(grants.map((row) => [row.name, row.roles]))).toEqual({
      apply_own_email_change: 'backoffice',
      cancel_email_change: 'backoffice',
      create_email_change_request: 'backoffice',
      fail_email_change_attempt: 'backoffice',
      email_change_cancel_until: '',
      email_is_reserved: 'app,backoffice',
      lock_login_email: 'app,backoffice',
      wedding_contact_email_change: 'app,support',
    });
  });

  it('RN06 - o contato novo só chega à outra pessoa dona daquele casamento', async () => {
    await as(marcos, async () => {
      expect(await contact(weddingId)).toEqual([{ email: newEmail }]);
      // Dono também do outro casamento, mas a troca não mexeu nele.
      expect(await contact(otherWeddingId)).toEqual([]);
    });
    for (const userId of [ana, juliana])
      await as(userId, async () => expect(await contact(weddingId)).toEqual([]));
  });

  it('RN06 - no Ver como o casal, só com a sessão daquele casamento aberta, e nunca a tabela', async () => {
    const staff = (
      await db.user.create({
        data: { email: `${randomUUID()}@kore.com.br`, platformRole: 'support' },
      })
    ).id;
    const session = async (wedding: string, endedAt: Date | null) =>
      (
        await db.supportSession.create({
          data: {
            id: uuidV7(),
            weddingId: wedding,
            adminUserId: staff,
            reason: 'Casal pediu ajuda para ver o painel.',
            startedAt: new Date(),
            lastSeenAt: new Date(),
            endedAt,
            endReason: endedAt ? 'exit' : null,
          },
        })
      ).id;
    const open = await session(weddingId, null);
    const ended = await session(weddingId, new Date());
    const asSupport = <T>(supportSessionId: string, work: () => Promise<T>) =>
      inTransaction(
        {
          settings: {
            'app.wedding_id': weddingId,
            'app.support_session_id': supportSessionId,
          },
          role: 'kore_support',
        },
        work,
      );

    await asSupport(open, async () => {
      expect(await contact(weddingId)).toEqual([{ email: newEmail }]);
      expect(await contact(otherWeddingId)).toEqual([]);
    });
    for (const id of [ended, randomUUID()])
      await asSupport(id, async () => expect(await contact(weddingId)).toEqual([]));
    await asSupport(open, async () => {
      await expect(api.query(`SELECT new_email FROM email_changes`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });
});
