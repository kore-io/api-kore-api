import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { seedReferrer } from '../support/factories/referrers';
import { seedWedding } from '../support/factories/weddings';

const DENIED = /permission denied/;

/**
 * O pedido de exclusão da conta direto no SQL (Conta RN08 e RN09; decisão
 * 484(8)): o app só lê o próprio pedido, não grava nada, e o que um dono precisa
 * saber do outro sai por função de leitura que devolve só o booleano (Peneira A1).
 */
describe('RLS e permissões do pedido de exclusão da conta (Conta RN08 e RN09; banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let api: Client;
  let owner: Client;
  let ana: string; // pediu primeiro
  let marcos: string; // o outro dono, que também pediu
  let bruno: string; // dono de outro casamento
  let weddingId: string;
  let otherWeddingId: string;
  let anaRequest: string;
  let marcosRequest: string;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    const user = async () =>
      (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
    [ana, marcos, bruno] = [await user(), await user(), await user()];
    weddingId = (await seedWedding({ db, ownerId: ana })).weddingId;
    await db.membership.create({ data: { weddingId, userId: marcos, role: 'owner' } });
    otherWeddingId = (await seedWedding({ db, ownerId: bruno })).weddingId;
    owner = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await owner.connect();
    anaRequest = uuidV7();
    marcosRequest = uuidV7();
    for (const [id, userId] of [
      [anaRequest, ana],
      [marcosRequest, marcos],
    ])
      await owner.query(
        `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on)
         VALUES ($1, $2, 'self', now(), current_date + 7)`,
        [id, userId],
      );
    // O casamento sai com o pedido de Marcos (o segundo conta como único dono).
    await owner.query(
      `UPDATE weddings SET deletion_scheduled_for = current_date + 7,
         deletion_requested_by_user_id = $2, account_deletion_request_id = $3 WHERE id = $1`,
      [weddingId, marcos, marcosRequest],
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
  const otherOwnerRequested = async (wedding: string) =>
    (await rows(`SELECT wedding_other_owner_deletion($1) AS requested`, [wedding]))[0].requested as
      boolean | null;
  const soleOwnerWeddings = async () =>
    (await rows(`SELECT account_deletion_sole_owner_weddings() AS id`)).map((row) => row.id);

  it('RN09 - cada pessoa lê só o próprio pedido, sem o motivo e sem a pessoa do Admin', async () => {
    await as(ana, async () => {
      expect(await rows(`SELECT user_id FROM account_deletion_requests`)).toEqual([
        { user_id: ana },
      ]);
      await expect(api.query(`SELECT reason FROM account_deletion_requests`)).rejects.toThrow(
        DENIED,
      );
    });
    await as(marcos, async () => {
      expect(await rows(`SELECT user_id FROM account_deletion_requests`)).toEqual([
        { user_id: marcos },
      ]);
      // Marcos não lê a linha de Ana, nem filtrando por ela.
      expect(
        await rows(`SELECT id FROM account_deletion_requests WHERE user_id = $1`, [ana]),
      ).toEqual([]);
    });
    await as(bruno, async () =>
      expect(await rows(`SELECT id FROM account_deletion_requests`)).toEqual([]),
    );
  });

  it.each([
    [
      'inserir',
      `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on)
       VALUES (gen_random_uuid(), current_user_id(), 'self', now(), current_date + 7)`,
    ],
    ['alterar', `UPDATE account_deletion_requests SET status = 'canceled', canceled_at = now()`],
    ['apagar', `DELETE FROM account_deletion_requests`],
    [
      'marcar um casamento',
      `UPDATE weddings SET account_deletion_request_id = NULL WHERE account_deletion_request_id IS NOT NULL`,
    ],
  ])('RN09 - o app não consegue %s: só as funções gravam', async (_, sql) => {
    await expect(as(marcos, () => api.query(sql))).rejects.toThrow(/permission denied|row-level/);
  });

  it.each([
    "SELECT request_account_deletion(gen_random_uuid(), current_user_id(), 'self', NULL, NULL, NULL, current_date + 7, now())",
    'SELECT cancel_account_deletion(current_user_id(), now())',
    'SELECT cancel_open_account_deletion(current_user_id(), now())',
  ])('RN09 - o app não executa a função de escrita: %s', async (sql) => {
    await expect(as(marcos, () => api.query(sql))).rejects.toThrow(DENIED);
  });

  it('RN09 - o backoffice lê a tabela, mas só escreve pela função', async () => {
    const backoffice = new Client({ connectionString: process.env.DATABASE_BACKOFFICE_URL });
    await backoffice.connect();
    await backoffice.query('SET ROLE kore_backoffice');
    try {
      expect(
        (await backoffice.query(`SELECT count(*)::int AS n FROM account_deletion_requests`)).rows[0]
          .n,
      ).toBeGreaterThanOrEqual(2);
      await expect(
        backoffice.query(`UPDATE account_deletion_requests SET status = 'completed'`),
      ).rejects.toThrow(DENIED);
      await expect(backoffice.query(`DELETE FROM account_deletion_requests`)).rejects.toThrow(
        DENIED,
      );
    } finally {
      await backoffice.end();
    }
  });

  it('RN09 (A1) - o dono sabe só que o outro pediu, no próprio casamento', async () => {
    await as(marcos, async () => expect(await otherOwnerRequested(weddingId)).toBe(true));
    await as(ana, async () => expect(await otherOwnerRequested(weddingId)).toBe(true));
    // Outro casamento, ou quem não é dono dele: nada.
    await as(marcos, async () => expect(await otherOwnerRequested(otherWeddingId)).toBeFalsy());
    await as(bruno, async () => expect(await otherOwnerRequested(weddingId)).toBeFalsy());
    await as(bruno, async () => expect(await otherOwnerRequested(otherWeddingId)).toBe(false));
  });

  it('RN09 (A1) - deixa de valer quando o outro desiste, e o Ver como o casal lê só da sessão aberta', async () => {
    await owner.query(
      `UPDATE account_deletion_requests SET status = 'canceled', canceled_at = now() WHERE id = $1`,
      [anaRequest],
    );
    try {
      await as(marcos, async () => expect(await otherOwnerRequested(weddingId)).toBe(false));
      await owner.query(
        `UPDATE account_deletion_requests SET status = 'scheduled', canceled_at = NULL WHERE id = $1`,
        [anaRequest],
      );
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
      const asSupport = <T>(sessionId: string, work: () => Promise<T>) =>
        inTransaction(
          {
            settings: { 'app.wedding_id': weddingId, 'app.support_session_id': sessionId },
            role: 'kore_support',
          },
          work,
        );
      await asSupport(open, async () => {
        expect(await otherOwnerRequested(weddingId)).toBe(true);
        await expect(api.query(`SELECT id FROM account_deletion_requests`)).rejects.toThrow(DENIED);
      });
      for (const id of [ended, randomUUID()])
        await asSupport(id, async () => expect(await otherOwnerRequested(weddingId)).toBeFalsy());
    } finally {
      await owner.query(
        `UPDATE account_deletion_requests SET status = 'scheduled', canceled_at = NULL WHERE id = $1`,
        [anaRequest],
      );
    }
  });

  it('S3 - só quem tem o casamento marcado pelo próprio pedido o vê em "ficar sozinho"', async () => {
    // Ana tem o pedido aberto, e o casamento saiu com o de Marcos: ele é avisado.
    await as(marcos, async () => expect(await soleOwnerWeddings()).toEqual([weddingId]));
    await as(ana, async () => expect(await soleOwnerWeddings()).toEqual([]));
    await as(bruno, async () => expect(await soleOwnerWeddings()).toEqual([]));
    // Ana desiste: já não há outro dono saindo.
    await owner.query(
      `UPDATE account_deletion_requests SET status = 'canceled', canceled_at = now() WHERE id = $1`,
      [anaRequest],
    );
    try {
      await as(marcos, async () => expect(await soleOwnerWeddings()).toEqual([]));
    } finally {
      await owner.query(
        `UPDATE account_deletion_requests SET status = 'scheduled', canceled_at = NULL WHERE id = $1`,
        [anaRequest],
      );
    }
  });

  it('RN09 - a pessoa que o login acabou de autenticar é lida só como booleano', async () => {
    const open = async (user: string) =>
      (await rows(`SELECT account_deletion_open($1) AS open`, [user]))[0].open;
    await as(ana, async () => expect(await open(ana)).toBe(true));
    await as(bruno, async () => expect(await open(bruno)).toBe(false));
  });

  it('RN11 (A1) - a trava sai por função: dono e colaboradora leem, o Ver como lê da sessão, outro casamento não', async () => {
    const collaborator = (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } }))
      .id;
    await db.membership.create({ data: { weddingId, userId: collaborator, role: 'collaborator' } });
    await owner.query(`UPDATE weddings SET blocked_at = now() WHERE id = $1`, [weddingId]);
    await owner.query(
      `UPDATE account_deletion_requests SET status = 'waiting_lock', access_removed_at = now(),
         hold_kind = 'wedding_blocked' WHERE id = $1`,
      [marcosRequest],
    );
    const hold = async (wedding: string) =>
      await rows(`SELECT kind, until FROM wedding_account_deletion_hold($1, now())`, [wedding]);
    try {
      for (const person of [ana, marcos, collaborator])
        await as(person, async () =>
          expect(await hold(weddingId)).toEqual([{ kind: 'wedding_blocked', until: null }]),
        );
      // Outro casamento, ou quem não tem vínculo: nada.
      await as(bruno, async () => expect(await hold(weddingId)).toEqual([]));
      await as(marcos, async () => expect(await hold(otherWeddingId)).toEqual([]));
      // A tabela do pedido segue fechada: só a função devolve o motivo.
      await as(collaborator, async () =>
        expect(await rows(`SELECT id FROM account_deletion_requests`)).toEqual([]),
      );
      // O backoffice lê pela função própria, sem depender do vínculo.
      const backoffice = await owner.query(
        `SELECT kind FROM account_deletion_hold_of_wedding($1, now())`,
        [weddingId],
      );
      expect(backoffice.rows).toEqual([{ kind: 'wedding_blocked' }]);
    } finally {
      await owner.query(`UPDATE weddings SET blocked_at = NULL WHERE id = $1`, [weddingId]);
      await owner.query(
        `UPDATE account_deletion_requests SET status = 'scheduled', access_removed_at = NULL,
           hold_kind = NULL, hold_until = NULL WHERE id = $1`,
        [marcosRequest],
      );
      await owner.query(`DELETE FROM memberships WHERE user_id = $1`, [collaborator]);
    }
  });

  it('as quatro tabelas da Conta valem também para o dono delas (FORCE)', async () => {
    const { rows: tables } = await owner.query<{ relname: string; forced: boolean }>(
      `SELECT relname, relrowsecurity AND relforcerowsecurity AS forced FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relname IN ('email_change_requests', 'email_changes', 'account_deletion_requests',
                         'data_export_requests')
       ORDER BY relname`,
    );
    expect(tables).toEqual(
      [
        'account_deletion_requests',
        'data_export_requests',
        'email_change_requests',
        'email_changes',
      ].map((relname) => ({ relname, forced: true })),
    );
  });

  it('RN21 - o pedido de exportação: cada pessoa lê só o próprio, e nunca o hash do token', async () => {
    const id = uuidV7();
    await owner.query(
      `INSERT INTO data_export_requests (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '24 hours')`,
      [id, ana, randomUUID()],
    );
    const own = () => rows(`SELECT id FROM data_export_requests`);
    await as(ana, async () => expect(await own()).toEqual([{ id }]));
    await as(bruno, async () => expect(await own()).toEqual([]));
    await as(ana, async () => {
      await expect(api.query(`SELECT token_hash FROM data_export_requests`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('RN10 a RN12 - as funções da execução são só do backoffice: o app não tira acesso nem apaga', async () => {
    for (const sql of [
      `SELECT * FROM remove_account_access('${anaRequest}', now(), current_date + 7)`,
      `SELECT * FROM lock_account_tombstone('${anaRequest}')`,
      `SELECT * FROM move_departed_contacts('${ana}')`,
      `SELECT tombstone_account('${anaRequest}', now())`,
      `SELECT drop_settled_closing_email('${ana}', now())`,
      `SELECT open_closing_stalled_alert('${ana}', now(), 100)`,
    ])
      await as(ana, async () => {
        await expect(api.query(sql)).rejects.toThrow(/permission denied/);
      });
  });

  describe('o indicador que saiu (RN15 e RN16)', () => {
    const inactive = async () => {
      const { userId } = await seedReferrer({ db, kind: 'seller', name: 'Caio Prado' });
      await owner.query(`UPDATE referrers SET status = 'inactive' WHERE user_id = $1`, [userId]);
      return userId;
    };
    const active = async () =>
      (await seedReferrer({ db, kind: 'seller', name: 'Lia Prado' })).userId;

    it('RN15 - o e-mail guardado do encerramento só cabe em indicador inativo', async () => {
      const keep = (userId: string) =>
        owner.query(`UPDATE referrers SET closing_email_encrypted = 'cifrado' WHERE user_id = $1`, [
          userId,
        ]);
      await expect(keep(await active())).rejects.toThrow(/chk_referrers_closing_email/);
      expect((await keep(await inactive())).rowCount).toBe(1);
    });

    it('RN16 - o documento de quem saiu serve a uma conta nova; entre as ativas, é único', async () => {
      const hash = randomUUID();
      const setTaxId = (userId: string) =>
        owner.query(
          `UPDATE referrers SET tax_id_type = 'cpf', tax_id_encrypted = 'cifrado',
             tax_id_hash = $2, tax_id_hash_version = 1 WHERE user_id = $1`,
          [userId, hash],
        );
      expect((await setTaxId(await inactive())).rowCount).toBe(1);
      expect((await setTaxId(await inactive())).rowCount).toBe(1);
      expect((await setTaxId(await active())).rowCount).toBe(1);
      await expect(setTaxId(await active())).rejects.toThrow(/uq_referrers_tax_id_hash/);
    });
  });

  describe('as regras da tabela e da lápide', () => {
    it('RN09 - um pedido aberto por pessoa', async () => {
      await expect(
        owner.query(
          `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on)
           VALUES ($1, $2, 'self', now(), current_date + 7)`,
          [uuidV7(), ana],
        ),
      ).rejects.toThrow(/uq_account_deletion_requests_open/);
      // Cancelado, um novo entra.
      await owner.query('BEGIN');
      try {
        await owner.query(
          `UPDATE account_deletion_requests SET status = 'canceled', canceled_at = now()
           WHERE id = $1`,
          [anaRequest],
        );
        await owner.query(
          `INSERT INTO account_deletion_requests (id, user_id, origin, requested_at, access_ends_on)
           VALUES ($1, $2, 'self', now(), current_date + 7)`,
          [uuidV7(), ana],
        );
      } finally {
        await owner.query('ROLLBACK');
      }
    });

    it('M2 - e-mail nulo só com a conta deleted, e a lápide não guarda nome nem avatar', async () => {
      const id = (
        await db.user.create({ data: { email: `${randomUUID()}@kore.local`, name: 'Ana Moreira' } })
      ).id;
      await expect(
        owner.query(`UPDATE users SET email = NULL WHERE id = $1`, [id]),
      ).rejects.toThrow(/chk_users_email_deleted/);
      await expect(
        owner.query(`UPDATE users SET status = 'deleted' WHERE id = $1`, [id]),
      ).rejects.toThrow(/chk_users_deleted_at/);
      await expect(
        owner.query(
          `UPDATE users SET status = 'deleted', deleted_at = now(), email = NULL WHERE id = $1`,
          [id],
        ),
      ).rejects.toThrow(/chk_users_tombstone/);
      await owner.query(
        `UPDATE users SET status = 'deleted', deleted_at = now(), email = NULL, name = NULL,
           avatar_key = NULL WHERE id = $1`,
        [id],
      );
      // O e-mail liberado vale para uma conta nova (a unicidade só vê os preenchidos).
      const again = await db.user.create({ data: { email: `${randomUUID()}@kore.local` } });
      expect(again.id).not.toBe(id);
    });

    it('RN13 - a marca só vale com a data de exclusão agendada', async () => {
      await expect(
        owner.query(
          `UPDATE weddings SET deletion_scheduled_for = NULL, deletion_requested_by_user_id = NULL
           WHERE id = $1`,
          [weddingId],
        ),
      ).rejects.toThrow(/chk_weddings_account_deletion_marked/);
    });

    it('RN13 - o expurgo zera a marca: a lápide não a guarda', async () => {
      await expect(
        owner.query(`UPDATE weddings SET status = 'purged' WHERE id = $1`, [weddingId]),
      ).rejects.toThrow(/chk_weddings_/);
      await owner.query('BEGIN');
      try {
        await expect(
          owner.query(
            `UPDATE weddings SET status = 'purged', purged_at = now(), slug = NULL, timezone = NULL,
               city = NULL, state = NULL, created_by_user_id = NULL, signup_source = NULL,
               deletion_scheduled_for = NULL, deletion_requested_by_user_id = NULL
             WHERE id = $1`,
            [weddingId],
          ),
        ).rejects.toThrow(
          /chk_weddings_account_deletion_tombstone|chk_weddings_account_deletion_marked/,
        );
      } finally {
        await owner.query('ROLLBACK');
      }
    });
  });
});
