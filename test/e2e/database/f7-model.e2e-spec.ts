import { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { purgeWeddingData } from '@/modules/access/infrastructure/backoffice/wedding-purge';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { seedWedding } from '../support/factories/weddings';

const RLS = /row-level security/;
const DENIED = /permission denied/;
const CHECK = /violates check constraint/;
const UNIQUE = /duplicate key value/;
const FOREIGN_KEY = /violates foreign key constraint/;
const HOUR = 60 * 60_000;

/**
 * Migration da F7 direto no SQL, com o usuário real da API (kore_api) nos
 * papéis do app, do grupo (kore_party) e do Ver como o casal (kore_support):
 * a chave Pix do casal (RN16), os tokens de cancelar (RN10), a lista de
 * presentes, os informados (RN08 e RN13) e o expurgo do casamento. Cada caso
 * numa transação desfeita; o cenário é gravado pelo kore_backoffice.
 */
describe('Migration da F7, Presentes (banco real, usuário kore_api; decisões 375 a 382)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;
  let api: Client;
  let ana: string; // dona
  let juliana: string; // colaboradora
  let stranger: string;
  let admin: string;
  let support: string;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
    api = new Client({ connectionString: process.env.DATABASE_URL });
    await api.connect();
    const user = async (platformRole: 'none' | 'admin' | 'support' = 'none') =>
      (await db.user.create({ data: { email: `${randomUUID()}@kore.local`, platformRole } })).id;
    [ana, juliana, stranger] = [await user(), await user(), await user()];
    [admin, support] = [await user('admin'), await user('support')];
  });

  afterAll(async () => {
    await api?.end();
    await app?.close();
  });

  type PixKeyData = Parameters<BackofficePrismaService['pixKey']['create']>[0]['data'];

  const pixKey = (weddingId: string, data: Partial<PixKeyData> = {}) =>
    db.pixKey.create({
      data: {
        weddingId,
        keyType: 'email',
        kind: 'first',
        keyEncrypted: 'cifrado',
        keyHash: `hash-${randomUUID()}`,
        keyMasked: 'ana***@gmail.com',
        holderName: 'Ana Beatriz Moreira',
        city: 'Campinas',
        status: 'active',
        requestedByUserId: ana,
        confirmedAt: new Date(),
        activeFrom: new Date(),
        ...data,
      } as PixKeyData,
    });

  /** O casamento de Ana, com Juliana colaboradora, dois grupos e a lista. */
  async function scenario() {
    const { weddingId } = await seedWedding({ db, ownerId: ana, collaboratorIds: [juliana] });
    await db.wedding.update({
      where: { id: weddingId },
      data: { status: 'published', publishedAt: new Date() },
    });
    const party = (name: string) =>
      db.party.create({
        data: { weddingId, name, linkToken: randomBytes(16).toString('base64url') },
      });
    const guest = (partyId: string, name: string) =>
      db.guest.create({ data: { weddingId, partyId, name } });
    const rocha = (await party('Família Rocha')).id;
    const duarte = (await party('Família Duarte')).id;
    const bruno = (await guest(rocha, 'Bruno Lima')).id;
    const carla = (await guest(duarte, 'Carla Duarte')).id;
    const image = await db.siteImage.create({
      data: {
        weddingId,
        keyToken: randomBytes(16).toString('hex'),
        storageKey: `site/${randomUUID()}/display.jpg`,
        sizeBytes: 1000,
      },
    });
    const gift = (position: number, data: { closedAt?: Date; deletedAt?: Date } = {}) =>
      db.gift.create({
        data: {
          weddingId,
          kind: 'item',
          title: 'Jogo de panelas',
          amountCents: 45_000,
          position,
          ...data,
        },
      });
    const open = (await gift(1, {})).id;
    const closed = (await gift(2, { closedAt: new Date() })).id;
    const trashed = (await gift(3, { deletedAt: new Date() })).id;
    const fund = (
      await db.gift.create({
        data: {
          weddingId,
          kind: 'fund',
          title: 'Lua de mel em Lisboa',
          suggestedAmountsCents: [10_000, 20_000, 50_000],
          imageId: image.id,
          position: 4,
        },
      })
    ).id;
    const declared = (partyId: string, signedByGuestId: string) =>
      db.declaredGift.create({
        data: {
          weddingId,
          giftId: fund,
          giftTitle: 'Lua de mel em Lisboa',
          partyId,
          signedByGuestId,
          amountCents: 50_000,
          message: 'Aproveitem muito!',
          idempotencyKey: randomUUID(),
          requestHash: 'corpo',
        },
      });
    const fromRocha = (await declared(rocha, bruno)).id;
    const fromDuarte = (await declared(duarte, carla)).id;
    return {
      weddingId,
      rocha,
      duarte,
      bruno,
      carla,
      imageId: image.id,
      open,
      closed,
      trashed,
      fund,
      fromRocha,
      fromDuarte,
    };
  }

  async function transaction<T>(
    settings: Record<string, string>,
    role: 'kore_party' | 'kore_support' | null,
    work: () => Promise<T>,
  ): Promise<T> {
    await api.query('BEGIN');
    try {
      for (const [key, value] of Object.entries(settings))
        await api.query('SELECT set_config($1, $2, true)', [key, value]);
      if (role) await api.query(`SET LOCAL ROLE ${role}`);
      return await work();
    } finally {
      await api.query('ROLLBACK');
    }
  }
  const as = <T>(userId: string, work: () => Promise<T>) =>
    transaction({ 'app.user_id': userId }, null, work);
  const asParty = <T>(weddingId: string, partyId: string, work: () => Promise<T>) =>
    transaction({ 'app.wedding_id': weddingId, 'app.party_id': partyId }, 'kore_party', work);

  async function asSupport<T>(
    staffUserId: string,
    weddingId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const session = await db.supportSession.create({
      data: {
        id: uuidV7(),
        adminUserId: staffUserId,
        weddingId,
        reason: 'Casal não achou a lista de presentes.',
        startedAt: new Date(),
        lastSeenAt: new Date(),
      },
    });
    return transaction(
      { 'app.wedding_id': weddingId, 'app.support_session_id': session.id },
      'kore_support',
      work,
    );
  }

  async function rejects(sql: string, params: unknown[], pattern: RegExp): Promise<void> {
    await api.query('SAVEPOINT s');
    await expect(api.query(sql, params)).rejects.toThrow(pattern);
    await api.query('ROLLBACK TO SAVEPOINT s');
  }

  const ids = async (table: string, weddingId: string) =>
    (
      await api.query<{ id: string }>(
        `SELECT id::text FROM ${table} WHERE wedding_id = $1 ORDER BY id`,
        [weddingId],
      )
    ).rows.map((row) => row.id);
  const sorted = (...values: string[]) => [...values].sort();

  describe('Chave Pix do casal', () => {
    it('RN16 - as pessoas donas leem todas as linhas; a colaboradora, só a chave em vigor; quem é de fora, nada', async () => {
      const { weddingId } = await scenario();
      const active = await pixKey(weddingId);
      const pending = await pixKey(weddingId, {
        kind: 'change',
        status: 'pending_activation',
        activeFrom: new Date(Date.now() + 48 * HOUR),
      });
      const canceled = await pixKey(weddingId, {
        kind: 'change',
        status: 'canceled',
        canceledAt: new Date(),
        cancelReason: 'user',
      });

      await as(ana, async () => {
        expect(await ids('pix_keys', weddingId)).toEqual(
          sorted(active.id, pending.id, canceled.id),
        );
      });
      await as(juliana, async () => {
        expect(await ids('pix_keys', weddingId)).toEqual([active.id]);
      });
      await as(stranger, async () => {
        expect(await ids('pix_keys', weddingId)).toEqual([]);
      });
    });

    it('RN07 e RN16 - passada a carência, a colaboradora já lê a chave nova, antes de a rotina rodar', async () => {
      const { weddingId } = await scenario();
      const old = await pixKey(weddingId);
      const due = await pixKey(weddingId, {
        kind: 'change',
        status: 'pending_activation',
        activeFrom: new Date(Date.now() - HOUR),
      });

      await as(juliana, async () => {
        expect(await ids('pix_keys', weddingId)).toEqual(sorted(old.id, due.id));
      });
    });

    it('RN16 - o kore_app não lê o cifrado nem os hashes, não grava, e o grupo não alcança a tabela', async () => {
      const { weddingId, rocha } = await scenario();
      const { id } = await pixKey(weddingId);

      await as(ana, async () => {
        for (const column of ['key_encrypted', 'key_hash', 'confirm_token_hash'])
          await rejects(`SELECT ${column} FROM pix_keys WHERE id = $1`, [id], DENIED);
        await rejects('UPDATE pix_keys SET city = $2 WHERE id = $1', [id, 'Valinhos'], DENIED);
        await rejects('DELETE FROM pix_keys WHERE id = $1', [id], DENIED);
        await rejects(
          `INSERT INTO pix_keys (id, updated_at, wedding_id, key_type, kind, key_encrypted,
             key_hash, key_masked, holder_name, city)
           VALUES ($1, now(), $2, 'email', 'first', 'x', 'x', 'x', 'x', 'x')`,
          [uuidV7(), weddingId],
          DENIED,
        );
      });
      await asParty(weddingId, rocha, async () => {
        await rejects('SELECT id FROM pix_keys', [], DENIED);
      });
    });

    it('RN10 - o app não lê nem grava os tokens de cancelar', async () => {
      await as(ana, async () => {
        await rejects('SELECT 1 FROM pix_key_cancel_tokens', [], DENIED);
        await rejects('DELETE FROM pix_key_cancel_tokens', [], DENIED);
      });
    });

    it('RN07 e RN08 - uma ativa e uma pendência por casamento, e as combinações que o banco recusa', async () => {
      const { weddingId } = await scenario();
      await pixKey(weddingId);
      await pixKey(weddingId, { kind: 'change', status: 'pending_confirmation' });

      await expect(pixKey(weddingId)).rejects.toThrow(/Unique constraint|duplicate key/);
      await expect(
        pixKey(weddingId, { status: 'pending_activation', activeFrom: new Date() }),
      ).rejects.toThrow(/Unique constraint|duplicate key/);

      const { weddingId: other } = await scenario();
      const invalid: Partial<PixKeyData>[] = [
        { status: 'pending_activation', activeFrom: null },
        { status: 'canceled', canceledAt: new Date() },
        { status: 'canceled', cancelReason: 'user' },
        { status: 'replaced', cancelReason: 'user' },
        { status: 'active', confirmTokenHash: 'hash' },
        { holderName: 'a'.repeat(81) },
        { city: 'a'.repeat(61) },
        { city: '' },
        { kind: 'holder', confirmedAt: new Date(), activeFrom: new Date(Date.now() + HOUR) },
        { kind: 'holder', status: 'active', confirmedAt: new Date(), activeFrom: null },
      ];
      for (const data of invalid)
        await expect(pixKey(other, data)).rejects.toThrow(/check constraint/);
    });

    it('RN12 (decisão 379) - no Ver como o casal, só a sessão de Admin lê a chave, sem o cifrado e sem gravar', async () => {
      const { weddingId } = await scenario();
      const { id } = await pixKey(weddingId);
      const { weddingId: other } = await scenario();
      await pixKey(other);

      await asSupport(admin, weddingId, async () => {
        expect((await api.query('SELECT id::text FROM pix_keys')).rows).toEqual([{ id }]);
        await rejects('SELECT key_encrypted FROM pix_keys', [], DENIED);
        await rejects('UPDATE pix_keys SET city = $1', ['Valinhos'], DENIED);
      });
      await asSupport(support, weddingId, async () => {
        expect((await api.query('SELECT id FROM pix_keys')).rows).toEqual([]);
        await rejects('SELECT 1 FROM pix_key_cancel_tokens', [], DENIED);
      });
    });

    it('RN12 - a sessão de Admin encerrada, ou de outro casamento, não lê a chave', async () => {
      const { weddingId } = await scenario();
      await pixKey(weddingId);
      const { weddingId: other } = await scenario();
      await pixKey(other);
      const session = (wedding: string, endedAt: Date | null) =>
        db.supportSession.create({
          data: {
            id: uuidV7(),
            adminUserId: admin,
            weddingId: wedding,
            reason: 'Casal não achou a chave Pix.',
            startedAt: new Date(),
            lastSeenAt: new Date(),
            endedAt,
            endReason: endedAt ? 'exit' : null,
          },
        });
      const ended = await session(weddingId, new Date());
      const elsewhere = await session(other, null);

      for (const { id } of [ended, elsewhere]) {
        await transaction(
          { 'app.wedding_id': weddingId, 'app.support_session_id': id },
          'kore_support',
          async () => {
            expect((await api.query('SELECT id FROM pix_keys')).rows).toEqual([]);
          },
        );
      }
    });
  });

  describe('Funções da chave: a barreira de dentro (RN01 e RN16)', () => {
    const REFUSED = /pix key cancel token refused/;
    const request = (weddingId: string) =>
      [
        `SELECT result FROM request_wedding_pix_key($1, $2, false, 'email', 'cifrado', $3,
           'x***@a.bc', 'Fulano', 'Campinas', $4, now() + interval '30 minutes', now(), $5)`,
        [uuidV7(), weddingId, `hash-${randomUUID()}`, randomUUID(), uuidV7()],
      ] as const;
    const confirm = (weddingId: string, tokenHash: string) =>
      [
        'SELECT result FROM confirm_wedding_pix_key($1, $2, now(), $3)',
        [weddingId, tokenHash, uuidV7()],
      ] as const;
    const token = (weddingId: string, pixKeyId: string, userId: string) =>
      [
        'SELECT add_pix_key_cancel_token($1, $2, $3, $4, $5, now())',
        [uuidV7(), weddingId, pixKeyId, userId, randomUUID()],
      ] as const;
    const view = (weddingId: string) =>
      [
        'SELECT key_masked FROM member_pix_key_view($1, now()) WHERE key_masked IS NOT NULL',
        [weddingId],
      ] as const;
    const lock = (weddingId: string) =>
      ['SELECT cause FROM my_pix_key_access_lock($1, now(), true)', [weddingId]] as const;

    const run = ([sql, params]: readonly [string, readonly unknown[]]) =>
      api.query<Record<string, string>>(sql, [...params]);
    const result = async (call: readonly [string, readonly unknown[]]) =>
      (await run(call)).rows[0]?.result;

    /** O casamento com a chave ativa, um pedido de Ana esperando o link e uma trava. */
    async function withRequest() {
      const s = await scenario();
      const active = await pixKey(s.weddingId);
      const tokenHash = randomUUID();
      const pending = await pixKey(s.weddingId, {
        kind: 'change',
        status: 'pending_confirmation',
        confirmTokenHash: tokenHash,
        confirmExpiresAt: new Date(Date.now() + HOUR),
        confirmedAt: null,
        activeFrom: null,
      });
      // Uma pessoa dona que saiu agora: a trava existe para quem pode vê-la.
      const former = await db.user.create({ data: { email: `${randomUUID()}@kore.local` } });
      await db.membership.create({
        data: { weddingId: s.weddingId, userId: former.id, role: 'owner', removedAt: new Date() },
      });
      return { ...s, active, pending, tokenHash };
    }

    it('RN01 - a colaboradora e quem é de fora não pedem, não confirmam, não criam link e não veem a trava', async () => {
      const s = await withRequest();

      for (const userId of [juliana, stranger])
        await as(userId, async () => {
          expect(await result(request(s.weddingId))).toBe('not_owner');
          expect(await result(confirm(s.weddingId, s.tokenHash))).toBe('not_owner');
          const [sql, params] = token(s.weddingId, s.pending.id, ana);
          await rejects(sql, [...params], REFUSED);
          expect((await run(lock(s.weddingId))).rows).toEqual([]);
        });
      // A leitura mascarada é da colaboradora; de fora, nada.
      await as(juliana, async () => expect((await run(view(s.weddingId))).rowCount).toBe(1));
      await as(stranger, async () => expect((await run(view(s.weddingId))).rows).toEqual([]));
      // A pessoa dona passa pelas mesmas chamadas.
      await as(ana, async () => {
        expect((await run(lock(s.weddingId))).rows).toEqual([{ cause: 'owners' }]);
        await run(token(s.weddingId, s.pending.id, ana));
        expect(await result(confirm(s.weddingId, s.tokenHash))).toBe('recent_access_change');
      });
    });

    it('RN16 - ser dona de um casamento não abre o de outro, e o link só vai a uma pessoa dona, de um pedido em andamento', async () => {
      const s = await withRequest();
      const marcos = (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
      const { weddingId: theirs } = await seedWedding({ db, ownerId: marcos });
      const tokenHash = randomUUID();
      const foreign = await pixKey(theirs, {
        kind: 'first',
        status: 'pending_confirmation',
        confirmTokenHash: tokenHash,
        confirmExpiresAt: new Date(Date.now() + HOUR),
        confirmedAt: null,
        activeFrom: null,
      });

      await as(ana, async () => {
        expect(await result(request(theirs))).toBe('not_owner');
        expect(await result(confirm(theirs, tokenHash))).toBe('not_owner');
        expect((await run(view(theirs))).rows).toEqual([]);
        expect((await run(lock(theirs))).rows).toEqual([]);
        for (const [sql, params] of [
          token(theirs, foreign.id, marcos),
          token(s.weddingId, foreign.id, ana),
          token(s.weddingId, s.pending.id, juliana),
          token(s.weddingId, s.pending.id, marcos),
          token(s.weddingId, s.active.id, ana),
        ])
          await rejects(sql, [...params], REFUSED);
      });
    });

    const cancel = (weddingId: string, pixKeyId: string) =>
      [
        'SELECT result FROM cancel_wedding_pix_key($1, $2, now(), $3)',
        [weddingId, pixKeyId, uuidV7()],
      ] as const;
    const byToken = [
      'SELECT cancel_pix_key_by_token($1, now(), $2)',
      ['hash-qualquer', uuidV7()],
    ] as const;

    it('RN10 - só uma pessoa dona do casamento cancela pelo app, e o cancelar pelo link não é do app', async () => {
      const s = await withRequest();
      const marcos = (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
      const { weddingId: theirs } = await seedWedding({ db, ownerId: marcos });
      const foreign = await pixKey(theirs);

      for (const userId of [juliana, stranger])
        await as(userId, async () => {
          expect(await result(cancel(s.weddingId, s.pending.id))).toBe('not_owner');
          await rejects(byToken[0], [...byToken[1]], DENIED);
        });
      await as(ana, async () => {
        expect(await result(cancel(theirs, foreign.id))).toBe('not_owner');
        // O pedido de outro casamento pelo id do meu: não há o que cancelar.
        expect(await result(cancel(s.weddingId, foreign.id))).toBe('not_found');
        await rejects(byToken[0], [...byToken[1]], DENIED);
        expect(await result(cancel(s.weddingId, s.pending.id))).toBe('ok');
      });
      await asParty(s.weddingId, s.rocha, async () => {
        for (const [sql, params] of [cancel(s.weddingId, s.pending.id), byToken])
          await rejects(sql, [...params], DENIED);
      });
      for (const staff of [admin, support])
        await asSupport(staff, s.weddingId, async () => {
          for (const [sql, params] of [cancel(s.weddingId, s.pending.id), byToken])
            await rejects(sql, [...params], DENIED);
        });
    });

    it('decisão 389 - na caixa de saída, o app só grava, e só a pessoa dona; ninguém mais a lê', async () => {
      const s = await withRequest();
      const insert = [
        `INSERT INTO pix_key_notices (id, wedding_id, recipient_user_id, kind, message_encrypted)
         VALUES ($1, $2, $3, 'first_confirm', 'cifrado')`,
        [uuidV7(), s.weddingId, ana],
      ] as const;

      await as(ana, async () => {
        await run(insert);
        for (const sql of [
          'SELECT 1 FROM pix_key_notices',
          'UPDATE pix_key_notices SET attempts = 1',
          'DELETE FROM pix_key_notices',
        ])
          await rejects(sql, [], DENIED);
      });
      for (const userId of [juliana, stranger])
        await as(userId, async () => rejects(insert[0], [...insert[1]], RLS));
      await asParty(s.weddingId, s.rocha, () => rejects(insert[0], [...insert[1]], DENIED));
      for (const staff of [admin, support])
        await asSupport(staff, s.weddingId, () =>
          rejects('SELECT 1 FROM pix_key_notices', [], DENIED),
        );
    });

    const dropAll = (weddingId: string) =>
      [
        "SELECT * FROM drop_pix_key_pending($1, 'blocked', NULL, now(), $2)",
        [weddingId, uuidV7()],
      ] as const;
    const dropMine = (weddingId: string) =>
      ['SELECT kind FROM drop_my_pix_key_pending($1, now(), $2)', [weddingId, uuidV7()]] as const;

    it('RN11 - pelo app, o pedido só cai por quem o fez, como pessoa dona; a queda pelo sistema não é do app', async () => {
      const s = await withRequest();
      const marcos = (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
      await db.membership.create({
        data: { weddingId: s.weddingId, userId: marcos, role: 'owner' },
      });
      await db.pixKey.update({ where: { id: s.pending.id }, data: { requestedByUserId: ana } });
      const { weddingId: theirs } = await seedWedding({ db, ownerId: stranger });
      await pixKey(theirs, {
        kind: 'first',
        status: 'pending_confirmation',
        confirmTokenHash: randomUUID(),
        confirmExpiresAt: new Date(Date.now() + HOUR),
        confirmedAt: null,
        activeFrom: null,
        requestedByUserId: ana,
      });

      // A colaboradora, quem é de fora e a outra pessoa dona (não pediu): nada cai.
      for (const userId of [juliana, stranger, marcos])
        await as(userId, async () => {
          expect((await run(dropMine(s.weddingId))).rows).toEqual([]);
          const [sql, params] = dropAll(s.weddingId);
          await rejects(sql, [...params], DENIED);
        });
      await as(ana, async () => {
        // Um casamento de que não é dona, mesmo com um pedido no nome dela.
        expect((await run(dropMine(theirs))).rows).toEqual([]);
        const [sql, params] = dropAll(s.weddingId);
        await rejects(sql, [...params], DENIED);
        expect((await run(dropMine(s.weddingId))).rows).toEqual([{ kind: 'change' }]);
      });
      await asParty(s.weddingId, s.rocha, async () => {
        for (const [sql, params] of [dropMine(s.weddingId), dropAll(s.weddingId)])
          await rejects(sql, [...params], DENIED);
      });
      for (const staff of [admin, support])
        await asSupport(staff, s.weddingId, async () => {
          for (const [sql, params] of [dropMine(s.weddingId), dropAll(s.weddingId)])
            await rejects(sql, [...params], DENIED);
        });
    });

    it('RN12 e decisão 379(b) - no banco, o Ver como o casal não lê os alertas nem o log', async () => {
      const s = await withRequest();

      for (const staff of [admin, support])
        await asSupport(staff, s.weddingId, async () => {
          await rejects('SELECT 1 FROM alerts', [], DENIED);
          await rejects('SELECT 1 FROM application_logs', [], DENIED);
        });
    });

    it('RN16 - as funções internas não são do app, e o grupo e o suporte não executam nenhuma', async () => {
      const s = await withRequest();
      const internal = [
        ['SELECT activate_due_pix_key($1, now(), $2)', [s.weddingId, uuidV7()]],
        ['SELECT * FROM pix_key_access_lock($1, now(), true)', [s.weddingId]],
        [
          'SELECT open_shared_pix_key_alert($1, $2, now(), $3)',
          [s.weddingId, s.active.keyHash, uuidV7()],
        ],
      ] as const;
      const appCalls = [
        request(s.weddingId),
        confirm(s.weddingId, s.tokenHash),
        token(s.weddingId, s.pending.id, ana),
        view(s.weddingId),
        lock(s.weddingId),
      ];
      const denied = async (calls: readonly (readonly [string, readonly unknown[]])[]) => {
        for (const [sql, params] of calls) await rejects(sql, [...params], DENIED);
      };

      for (const userId of [ana, juliana]) await as(userId, () => denied(internal));
      await asParty(s.weddingId, s.rocha, () => denied([...internal, ...appCalls]));
      for (const staff of [admin, support])
        await asSupport(staff, s.weddingId, () => denied([...internal, ...appCalls]));
    });
  });

  describe('Lista de presentes', () => {
    it('RN04 - o casal e a colaboradora montam a lista; quem é de fora não vê nem grava', async () => {
      const { weddingId, open } = await scenario();
      const insert = `INSERT INTO gifts (id, updated_at, wedding_id, kind, title, amount_cents, position)
        VALUES ($1, now(), $2, 'item', 'Cafeteira', 38000, 9)`;

      for (const userId of [ana, juliana]) {
        await as(userId, async () => {
          await api.query(insert, [uuidV7(), weddingId]);
          const updated = await api.query('UPDATE gifts SET position = 8 WHERE id = $1', [open]);
          expect(updated.rowCount).toBe(1);
          await rejects('DELETE FROM gifts WHERE id = $1', [open], DENIED);
          await rejects(
            'UPDATE gifts SET wedding_id = $2 WHERE id = $1',
            [open, weddingId],
            DENIED,
          );
        });
      }
      await as(stranger, async () => {
        expect(await ids('gifts', weddingId)).toEqual([]);
        await rejects(insert, [uuidV7(), weddingId], RLS);
      });
    });

    it('Presentes no site RN01 e RN09 - a lista pública só sai com o site no ar, sem nada da chave; o grupo e o suporte não a chamam', async () => {
      const { weddingId, rocha } = await scenario();
      await db.section.updateMany({ where: { weddingId, type: 'gifts' }, data: { enabled: true } });
      await pixKey(weddingId);
      const call = async () =>
        (
          await api.query<{ list: { items: unknown[] } | null }>(
            'SELECT site_gift_list($1, now()) AS list',
            [weddingId],
          )
        ).rows[0].list;

      const live = await call();
      expect(live?.items.length).toBeGreaterThan(0);
      expect(JSON.stringify(live)).not.toMatch(/keyMasked|holderName|keyEncrypted|keyHash/);
      for (const data of [
        { blockedAt: new Date() },
        { blockedAt: null, status: 'expired' as const },
        { status: 'draft' as const, publishedAt: null, publicationSource: null, endDate: null },
      ]) {
        await db.wedding.update({ where: { id: weddingId }, data });
        expect(await call()).toBeNull();
      }
      await asParty(weddingId, rocha, () =>
        rejects('SELECT site_gift_list($1, now())', [weddingId], DENIED),
      );
      for (const staff of [admin, support])
        await asSupport(staff, weddingId, () =>
          rejects('SELECT site_gift_list($1, now())', [weddingId], DENIED),
        );
    });

    it('Presentes no site RN07 - a chave cifrada só sai pela função do código, com o site no ar; o grupo e o suporte não a chamam', async () => {
      const { weddingId, rocha, open } = await scenario();
      await db.section.updateMany({ where: { weddingId, type: 'gifts' }, data: { enabled: true } });
      await pixKey(weddingId);
      const { slug } = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
      const sql = 'SELECT site_gift_pix_payload($1, $2, now()) AS payload';
      const call = async () =>
        (await api.query<{ payload: { key: unknown } | null }>(sql, [slug, open])).rows[0]
          ?.payload ?? null;

      expect((await call())?.key).toEqual(
        expect.objectContaining({ keyEncrypted: expect.any(String) }),
      );
      // Sem o presente na lista, o cifrado não sai.
      expect((await api.query(sql, [slug, uuidV7()])).rows[0]).toEqual({
        payload: expect.objectContaining({ gift: null, key: null }),
      });
      await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
      expect(await call()).toBeNull();
      await asParty(weddingId, rocha, () => rejects(sql, [slug, open], DENIED));
      for (const staff of [admin, support])
        await asSupport(staff, weddingId, () => rejects(sql, [slug, open], DENIED));
    });

    it('Presentes informados RN02 - o grupo pergunta só pelos presentes do casamento dele na lista; o app e o suporte não chamam a função', async () => {
      const { weddingId, rocha, open } = await scenario();
      const other = await scenario();
      await db.section.updateMany({ where: { type: 'gifts' }, data: { enabled: true } });
      await pixKey(weddingId);
      const sql = 'SELECT party_listed_gift($1, now()) AS gift';
      const call = async (id: string) =>
        (await api.query<{ gift: { hasKey: boolean } | null }>(sql, [id])).rows[0].gift;

      await asParty(weddingId, rocha, async () => {
        expect(await call(open)).toEqual({ title: expect.any(String), hasKey: true });
        expect(await call(other.open)).toBeNull();
      });
      await asParty(other.weddingId, other.rocha, async () => {
        expect(await call(other.open)).toEqual({ title: expect.any(String), hasKey: false });
      });
      await as(ana, () => rejects(sql, [open], DENIED));
      for (const staff of [admin, support])
        await asSupport(staff, weddingId, () => rejects(sql, [open], DENIED));
    });

    it('RN01 - item com valor, cota com 1 a 4 sugestões, todos de R$ 1 a R$ 20.000', async () => {
      const { weddingId } = await scenario();
      const insert = (
        kind: string,
        amount: number | null,
        suggested: (number | null)[] | null,
        title = 'Presente',
        description: string | null = null,
      ) =>
        [
          `INSERT INTO gifts (id, updated_at, wedding_id, kind, title, description, amount_cents,
             suggested_amounts_cents, position) VALUES ($1, now(), $2, $3, $4, $5, $6, $7, 9)`,
          [uuidV7(), weddingId, kind, title, description, amount, suggested],
        ] as const;

      await as(ana, async () => {
        for (const [sql, params] of [
          insert('item', 100, null, 'a'.repeat(80), 'a'.repeat(500)),
          insert('item', 2_000_000, null),
          insert('fund', null, [100]),
          insert('fund', null, [100, 200, 300, 2_000_000]),
        ])
          await api.query(sql, [...params]);
        for (const [sql, params] of [
          insert('item', null, null),
          insert('item', 99, null),
          insert('item', 2_000_001, null),
          insert('item', 100, [100]),
          insert('fund', null, null),
          insert('fund', 100, [100]),
          insert('fund', null, []),
          insert('fund', null, [100, 200, 300, 400, 500]),
          insert('fund', null, [99]),
          insert('fund', null, [100, 2_000_001]),
          insert('fund', null, [100, null]),
          insert('item', 100, null, ''),
          insert('item', 100, null, 'a'.repeat(81)),
          insert('item', 100, null, 'Presente', 'a'.repeat(501)),
        ])
          await rejects(sql, [...params], CHECK);
      });
    });

    it('RN02 - a foto é do mesmo casamento e, apagada, só o image_id fica nulo', async () => {
      const { weddingId, fund, imageId } = await scenario();
      const other = await scenario();

      await as(ana, async () => {
        await rejects(
          'UPDATE gifts SET image_id = $2 WHERE id = $1',
          [fund, other.imageId],
          FOREIGN_KEY,
        );
      });
      await db.siteImage.delete({ where: { id: imageId } });
      expect(await db.gift.findUniqueOrThrow({ where: { id: fund } })).toMatchObject({
        weddingId,
        imageId: null,
      });
    });

    it('RN09 - o grupo vê só o que está na lista do próprio casamento, e só as colunas do site', async () => {
      const { weddingId, rocha, open, fund } = await scenario();
      await scenario();

      await asParty(weddingId, rocha, async () => {
        const rows = await api.query<{ id: string }>('SELECT id::text FROM gifts');
        expect(rows.rows.map((row) => row.id).sort()).toEqual(sorted(open, fund));
        for (const column of ['description', 'image_id', 'position'])
          await rejects(`SELECT ${column} FROM gifts`, [], DENIED);
        await rejects('UPDATE gifts SET title = $1', ['x'], DENIED);
        await rejects('DELETE FROM gifts', [], DENIED);
      });
    });
  });

  describe('Presentes informados', () => {
    const declare = (
      data: {
        weddingId: string;
        giftId: string;
        partyId: string;
        guestId: string | null;
        message?: string | null;
        amount?: number;
        key?: string;
      },
      extra: { column: string; value: string } | null = null,
    ) =>
      [
        `INSERT INTO declared_gifts (id, created_at, updated_at, wedding_id, gift_id, gift_title,
           party_id, signed_by_guest_id, amount_cents, message, idempotency_key, request_hash
           ${extra ? `, ${extra.column}` : ''})
         VALUES ($1, now(), now(), $2, $3, 'Lua de mel em Lisboa', $4, $5, $6, $7, $8, 'corpo'
           ${extra ? ', $9' : ''})`,
        [
          uuidV7(),
          data.weddingId,
          data.giftId,
          data.partyId,
          data.guestId,
          data.amount ?? 10_000,
          data.message ?? null,
          data.key ?? randomUUID(),
          ...(extra ? [extra.value] : []),
        ],
      ] as const;

    it('RN03 e RN04 - o grupo informa em nome próprio, só um presente da lista, e lê só os seus', async () => {
      const s = await scenario();
      const base = { weddingId: s.weddingId, giftId: s.fund, partyId: s.rocha, guestId: s.bruno };

      await asParty(s.weddingId, s.rocha, async () => {
        const [sql, params] = declare({ ...base, message: 'Parabéns!' });
        await api.query(sql, [...params]);
        const own = await api.query('SELECT party_id::text AS party FROM declared_gifts');
        expect(own.rows).toEqual([{ party: s.rocha }, { party: s.rocha }]);

        const refused: Partial<typeof base>[] = [
          { guestId: s.carla }, // de outro grupo
          { partyId: s.duarte, guestId: s.carla },
          { giftId: s.closed },
          { giftId: s.trashed },
        ];
        for (const change of refused) {
          const [bad, values] = declare({ ...base, ...change });
          await rejects(bad, [...values], RLS);
        }
        const [unsigned, values] = declare({ ...base, guestId: null });
        await rejects(unsigned, [...values], RLS);
        const [hidden, hiddenValues] = declare(base, {
          column: 'hidden_at',
          value: new Date().toISOString(),
        });
        await rejects(hidden, [...hiddenValues], DENIED);
      });
    });

    it('RN04 e RN05 - o grupo só desfaz: não muda o valor, não volta atrás, não vê a ocultação', async () => {
      const s = await scenario();

      await asParty(s.weddingId, s.rocha, async () => {
        await rejects('SELECT hidden_at FROM declared_gifts', [], DENIED);
        await rejects('UPDATE declared_gifts SET amount_cents = 100', [], DENIED);
        await rejects('DELETE FROM declared_gifts', [], DENIED);
        await rejects(
          'UPDATE declared_gifts SET withdrawn_at = NULL WHERE id = $1',
          [s.fromRocha],
          RLS,
        );
        const own = await api.query(
          'UPDATE declared_gifts SET withdrawn_at = now() WHERE id = ANY($1)',
          [[s.fromRocha, s.fromDuarte]],
        );
        expect(own.rowCount).toBe(1);
      });
    });

    it('RN04 - a chave de idempotência é única no casamento, também entre grupos, e os valores têm faixa', async () => {
      const s = await scenario();
      const key = randomUUID();
      const base = { weddingId: s.weddingId, giftId: s.fund, partyId: s.rocha, guestId: s.bruno };
      await db.declaredGift.update({ where: { id: s.fromDuarte }, data: { idempotencyKey: key } });

      await asParty(s.weddingId, s.rocha, async () => {
        const [sql, params] = declare({ ...base, key });
        await rejects(sql, [...params], UNIQUE);
        for (const change of [
          { amount: 99 },
          { amount: 2_000_001 },
          { message: 'a'.repeat(501) },
        ]) {
          const [bad, values] = declare({ ...base, ...change });
          await rejects(bad, [...values], CHECK);
        }
      });
    });

    it('RN06 a RN08 - o app lê pelo vínculo; só o casal oculta, em nome próprio; ninguém insere ou apaga', async () => {
      const s = await scenario();

      await as(ana, async () => {
        expect(await ids('declared_gifts', s.weddingId)).toEqual(sorted(s.fromRocha, s.fromDuarte));
        const hidden = await api.query(
          `UPDATE declared_gifts SET hidden_at = now(), hidden_by_user_id = $2 WHERE id = $1`,
          [s.fromRocha, ana],
        );
        expect(hidden.rowCount).toBe(1);
        await rejects(
          `UPDATE declared_gifts SET hidden_at = now(), hidden_by_user_id = $2 WHERE id = $1`,
          [s.fromRocha, juliana],
          RLS,
        );
        await rejects('UPDATE declared_gifts SET withdrawn_at = now()', [], DENIED);
        await rejects('UPDATE declared_gifts SET message = NULL', [], DENIED);
        await rejects('DELETE FROM declared_gifts', [], DENIED);
        const [sql, params] = declare({
          weddingId: s.weddingId,
          giftId: s.fund,
          partyId: s.rocha,
          guestId: s.bruno,
        });
        await rejects(sql, [...params], DENIED);
      });
      await as(juliana, async () => {
        expect(await ids('declared_gifts', s.weddingId)).toHaveLength(2);
        const hidden = await api.query('UPDATE declared_gifts SET hidden_at = now()');
        expect(hidden.rowCount).toBe(0);
      });
      await as(stranger, async () => {
        expect(await ids('declared_gifts', s.weddingId)).toEqual([]);
      });
    });

    it('RN13 (375, T7) - presente e grupo expurgados anulam só a coluna do filho', async () => {
      const s = await scenario();
      await db.declaredGift.update({ where: { id: s.fromRocha }, data: { message: null } });

      await db.gift.delete({ where: { id: s.fund } });
      expect(await db.declaredGift.findUniqueOrThrow({ where: { id: s.fromRocha } })).toMatchObject(
        { weddingId: s.weddingId, giftId: null, giftTitle: 'Lua de mel em Lisboa' },
      );
      // O grupo leva os convidados; a mensagem já foi limpa.
      await db.party.delete({ where: { id: s.rocha } });
      expect(await db.declaredGift.findUniqueOrThrow({ where: { id: s.fromRocha } })).toMatchObject(
        { partyId: null, signedByGuestId: null, message: null, amountCents: 50_000 },
      );
    });

    it('RN13 - o banco recusa apagar quem assinou sem limpar a mensagem antes', async () => {
      const s = await scenario();

      await expect(db.guest.delete({ where: { id: s.bruno } })).rejects.toThrow(
        /chk_declared_gifts_message_signer|check constraint/,
      );
      await db.declaredGift.update({ where: { id: s.fromRocha }, data: { message: null } });
      await db.guest.delete({ where: { id: s.bruno } });
      expect(await db.declaredGift.findUniqueOrThrow({ where: { id: s.fromRocha } })).toMatchObject(
        { partyId: s.rocha, signedByGuestId: null },
      );
    });

    it('RN08 e RN10 - o Ver como o casal lê a lista e os informados do casamento da sessão, sem gravar', async () => {
      const s = await scenario();
      await scenario();

      for (const staff of [admin, support]) {
        await asSupport(staff, s.weddingId, async () => {
          expect((await api.query('SELECT 1 FROM gifts')).rowCount).toBe(4);
          expect((await api.query('SELECT 1 FROM declared_gifts')).rowCount).toBe(2);
          await rejects('UPDATE gifts SET position = 9', [], DENIED);
          await rejects('UPDATE declared_gifts SET hidden_at = now()', [], DENIED);
        });
      }
    });

    it('Presentes informados RN08 (decisão 385) - o suporte não lê o valor, a mensagem, quem assinou nem a assinatura do envio; só a sessão do Admin os recebe, pela função', async () => {
      const s = await scenario();
      const other = await scenario();
      const call = 'SELECT id, amount_cents FROM support_declared_gift_details($1::uuid[])';
      const ids = [s.fromRocha, other.fromRocha];

      for (const staff of [admin, support])
        await asSupport(staff, s.weddingId, async () => {
          for (const column of [
            'amount_cents',
            'message',
            'signed_by_guest_id',
            'request_hash',
            'idempotency_key',
          ])
            await rejects(`SELECT ${column} FROM declared_gifts`, [], DENIED);
          const { rows } = await api.query<{ id: string }>(call, [ids]);
          expect(rows.map((row) => row.id)).toEqual(staff === admin ? [s.fromRocha] : []);
        });
      await as(ana, () => rejects(call, [ids], DENIED));
      await asParty(s.weddingId, s.rocha, () => rejects(call, [ids], DENIED));
    });
  });

  describe('Marcas, central e expurgo', () => {
    it('RN14 e RN18 - o grupo marca só o primeiro presente informado; o app não grava as marcas', async () => {
      const s = await scenario();

      await asParty(s.weddingId, s.rocha, async () => {
        const marked = await api.query('UPDATE wedding_stats SET first_gift_declared_at = now()');
        expect(marked.rowCount).toBe(1);
        await rejects('UPDATE wedding_stats SET pix_key_activated_at = now()', [], DENIED);
      });
      await as(ana, async () => {
        for (const column of ['pix_key_activated_at', 'first_gift_declared_at'])
          await rejects(`UPDATE wedding_stats SET ${column} = now()`, [], DENIED);
      });
    });

    it('Dashboard RN02 (F7) - o estado da chave só sai para quem é do casamento ou para a sessão de suporte dele; o grupo e o de outro casamento recebem nulo', async () => {
      const s = await scenario();
      // Um segundo casamento, de outra pessoa dona (a Ana e a Juliana não têm vínculo).
      const other = await seedWedding({ db, ownerId: stranger });
      await pixKey(s.weddingId);
      const sql = 'SELECT wedding_pix_key_state($1, now()) AS state';
      const stateOf = async (weddingId: string) =>
        (await api.query<{ state: string | null }>(sql, [weddingId])).rows[0].state;

      // A pessoa dona: o do casamento dela, e nulo para o de outro.
      await as(ana, async () => {
        expect(await stateOf(s.weddingId)).toBe('active');
        expect(await stateOf(other.weddingId)).toBeNull();
      });
      // A colaboradora também vê o do casamento dela.
      await as(juliana, async () => {
        expect(await stateOf(s.weddingId)).toBe('active');
        expect(await stateOf(other.weddingId)).toBeNull();
      });
      // A sessão de suporte (Admin ou suporte): só o casamento da sessão.
      for (const staff of [admin, support])
        await asSupport(staff, s.weddingId, async () => {
          expect(await stateOf(s.weddingId)).toBe('active');
          expect(await stateOf(other.weddingId)).toBeNull();
        });
      // Quem não é de nenhum dos dois.
      await as(stranger, async () => {
        expect(await stateOf(s.weddingId)).toBeNull();
      });
      // O grupo não chama a função.
      await asParty(s.weddingId, s.rocha, () => rejects(sql, [s.weddingId], DENIED));
    });

    it('Presentes informados RN05 e RN10 - o grupo só avisa e retira o próprio aviso, no estado certo; o app e o suporte não chamam as funções', async () => {
      const s = await scenario();
      const notify = 'SELECT notify_gift($1, $2::uuid[])';
      const withdraw = 'SELECT withdraw_gift_notification($1)';
      const forget = 'SELECT gift_notifications_forget($1, $2::uuid[])';
      const ids = [uuidV7(), uuidV7()];

      await asParty(s.weddingId, s.rocha, async () => {
        // O aviso de outro grupo, e o próprio ainda não desfeito.
        await rejects(notify, [s.fromDuarte, ids], /fora do grupo da transação/);
        await rejects(withdraw, [s.fromRocha], /fora do grupo da transação/);
        await rejects(forget, [s.weddingId, [s.fromRocha]], DENIED);
        await api.query(notify, [s.fromRocha, ids]);
        // Chamada outra vez para o mesmo aviso: não duplica e não devolve ninguém.
        const again = await api.query<{ notify_gift: string[] }>(notify, [s.fromRocha, ids]);
        expect(again.rows[0].notify_gift).toEqual([]);
      });
      const entries = await db.notification.findMany({
        where: { weddingId: s.weddingId, type: 'gift' },
      });
      expect(entries.map((row) => [row.count, (row.payload as unknown[]).length])).toEqual(
        entries.map(() => [1, 1]),
      );
      await as(ana, async () => {
        await rejects(notify, [s.fromRocha, ids], DENIED);
        await rejects(withdraw, [s.fromRocha], DENIED);
        await rejects(forget, [s.weddingId, [s.fromRocha]], DENIED);
      });
      for (const staff of [admin, support])
        await asSupport(staff, s.weddingId, async () => {
          await rejects(notify, [s.fromRocha, ids], DENIED);
          await rejects(forget, [s.weddingId, [s.fromRocha]], DENIED);
        });
    });

    it('Presentes informados RN10 - o aviso gift na central é só das pessoas donas', async () => {
      const s = await scenario();
      for (const userId of [ana, juliana])
        await db.notification.create({
          data: {
            userId,
            weddingId: s.weddingId,
            type: 'gift',
            groupKey: `gift:${s.weddingId}`,
            payload: [],
          },
        });
      const visible = () =>
        api.query('SELECT 1 FROM notifications WHERE wedding_id = $1', [s.weddingId]);

      await as(ana, async () => expect((await visible()).rowCount).toBe(1));
      await as(juliana, async () => expect((await visible()).rowCount).toBe(0));
    });

    it('Chave Pix do casal RN19 e Lista RN09 - o expurgo do casamento apaga chave, tokens, informados e presentes; o alerta fica', async () => {
      const s = await scenario();
      const key = await pixKey(s.weddingId);
      await db.pixKeyCancelToken.create({
        data: {
          weddingId: s.weddingId,
          pixKeyId: key.id,
          userId: ana,
          tokenHash: randomUUID(),
        },
      });
      await db.alert.create({
        data: {
          type: 'pix_key_shared',
          weddingId: s.weddingId,
          entityType: 'wedding',
          entityId: s.weddingId,
        },
      });

      await db.$transaction((tx) =>
        purgeWeddingData({ tx, weddingId: s.weddingId, now: new Date() }),
      );

      const where = { where: { weddingId: s.weddingId } };
      expect(
        await Promise.all([
          db.pixKey.count(where),
          db.pixKeyCancelToken.count(where),
          db.declaredGift.count(where),
          db.gift.count(where),
          db.siteImage.count(where),
          db.guest.count(where),
        ]),
      ).toEqual([0, 0, 0, 0, 0, 0]);
      expect(await db.alert.count(where)).toBe(1);
    });
  });
});
