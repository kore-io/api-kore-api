import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { PurgeTrash } from '@/modules/guests/application/trash/purge-trash.use-case';
import { siteImageKeys } from '@/modules/site/domain/site-image';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { signedInUser, staffUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

interface Gift {
  id: string;
  title: string;
  position: number;
  closedAt: string | null;
}

/**
 * Remover, restaurar e expurgar presentes pela Lixeira (Lista de presentes RN07,
 * RN09 e RN10; Lixeira RN01, RN08, RN09 e RN10; decisões 375, D14, 379 e 380).
 */
describe('Lista de presentes: a lixeira (banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());

  async function couple() {
    const ana = await signedInUser({ app });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    return { weddingId, ana, juliana };
  }

  const base = (weddingId: string) => `/v1/weddings/${weddingId}/gifts`;
  const post = (url: string, cookie: string, body: object = {}) =>
    http().post(url).set('Cookie', cookie).set('Origin', APP_ORIGIN).send(body);
  async function create(cookie: string, weddingId: string, title: string, extra: object = {}) {
    const body = { kind: 'item', title, amountCents: 10_000, ...extra };
    return (await post(base(weddingId), cookie, body).expect(201)).body as Gift;
  }
  const remove = (cookie: string, weddingId: string, giftId: string) =>
    http()
      .delete(`${base(weddingId)}/${giftId}`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN);
  const restore = (cookie: string, weddingId: string, id: string) =>
    post(`/v1/weddings/${weddingId}/trash/restore`, cookie, { type: 'gift', id });
  const trash = async (cookie: string, weddingId: string) =>
    (await http().get(`/v1/weddings/${weddingId}/trash`).set('Cookie', cookie).expect(200)).body
      .data as { type: string; id: string; name: string; closed?: boolean; purgeAt: string }[];
  const listed = async (cookie: string, weddingId: string) =>
    (await http().get(base(weddingId)).set('Cookie', cookie).expect(200)).body.data as Gift[];
  const declare = (weddingId: string, gift: Gift, state: object = {}) =>
    db.declaredGift.create({
      data: {
        weddingId,
        giftId: gift.id,
        giftTitle: gift.title,
        amountCents: 10_000,
        idempotencyKey: randomUUID(),
        requestHash: 'hash',
        ...state,
      },
    });
  const logs = async (weddingId: string) =>
    (
      await db.applicationLog.findMany({
        where: { weddingId, action: { startsWith: 'gift.' } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    ).map(({ action, actorUserId, entityType, entityId, data }) => ({
      action,
      actorUserId,
      entityType,
      entityId,
      data,
    }));

  async function readyImage(weddingId: string): Promise<string> {
    const id = uuidV7();
    const keyToken = randomBytes(16).toString('hex');
    const keys = siteImageKeys({ keyToken });
    await db.siteImage.create({
      data: {
        id,
        keyToken,
        weddingId,
        status: 'ready',
        storageKey: keys.display,
        thumbKey: keys.thumb,
        ogKey: keys.og,
        sizeBytes: 3,
        width: 10,
        height: 10,
        readyAt: new Date(),
        unusedSince: new Date(),
      },
    });
    return id;
  }

  it('RN07 e RN10 - o casal remove também o presente informado, que guarda o título; o log leva só ids', async () => {
    const { weddingId, ana } = await couple();
    const pots = await create(ana.cookie, weddingId, 'Jogo de panelas');
    const declared = await declare(weddingId, pots);

    await remove(ana.cookie, weddingId, pots.id).expect(204);

    expect(await listed(ana.cookie, weddingId)).toEqual([]);
    expect(await trash(ana.cookie, weddingId)).toEqual([
      expect.objectContaining({
        type: 'gift',
        id: pots.id,
        name: 'Jogo de panelas',
        closed: false,
        purgeAt: expect.any(String),
      }),
    ]);
    expect(await db.declaredGift.findUniqueOrThrow({ where: { id: declared.id } })).toMatchObject({
      giftId: pots.id,
      giftTitle: 'Jogo de panelas',
    });
    expect(await logs(weddingId)).toEqual([
      {
        action: 'gift.deleted',
        actorUserId: ana.userId,
        entityType: 'gift',
        entityId: pots.id,
        data: null,
      },
    ]);
    expect((await remove(ana.cookie, weddingId, pots.id).expect(404)).body.error).toBe(
      'GIFT_NOT_FOUND',
    );
  });

  it('RN07 - a cerimonialista não remove o informado, nem só com o oculto; o só com desfeito e o sem informados, sim', async () => {
    const { weddingId, juliana } = await couple();
    const hidden = await create(juliana.cookie, weddingId, 'Com oculto');
    const undone = await create(juliana.cookie, weddingId, 'Com desfeito');
    const clean = await create(juliana.cookie, weddingId, 'Sem informados');
    await declare(weddingId, hidden, { hiddenAt: new Date() });
    await declare(weddingId, undone, { withdrawnAt: new Date() });

    const refused = await remove(juliana.cookie, weddingId, hidden.id).expect(403);
    await remove(juliana.cookie, weddingId, undone.id).expect(204);
    await remove(juliana.cookie, weddingId, clean.id).expect(204);

    expect(refused.body.error).toBe('GIFT_HAS_DECLARATIONS');
    expect((await listed(juliana.cookie, weddingId)).map((gift) => gift.id)).toEqual([hidden.id]);
  });

  it('RN07 e Lixeira RN09 - restaurar devolve como estava: o encerrado volta aos Encerrados, na posição que tinha', async () => {
    const { weddingId, juliana } = await couple();
    const first = await create(juliana.cookie, weddingId, 'Primeiro');
    const coffee = await create(juliana.cookie, weddingId, 'Cafeteira');
    const last = await create(juliana.cookie, weddingId, 'Último');
    const closed = (await post(`${base(weddingId)}/${coffee.id}/close`, juliana.cookie).expect(200))
      .body as Gift;
    await remove(juliana.cookie, weddingId, coffee.id).expect(204);
    expect(await trash(juliana.cookie, weddingId)).toEqual([
      expect.objectContaining({ id: coffee.id, closed: true }),
    ]);

    const restored = await restore(juliana.cookie, weddingId, coffee.id).expect(200);

    expect(restored.body).toEqual({
      type: 'gift',
      id: coffee.id,
      name: 'Cafeteira',
      closed: true,
    });
    expect(
      (await listed(juliana.cookie, weddingId)).map(({ id, position, closedAt }) => ({
        id,
        position,
        closedAt,
      })),
    ).toEqual(
      [first, { ...coffee, closedAt: closed.closedAt }, last].map(({ id, position, closedAt }) => ({
        id,
        position,
        closedAt,
      })),
    );
    expect((await logs(weddingId)).map((log) => [log.action, log.entityId, log.data])).toEqual([
      ['gift.deleted', coffee.id, null],
      ['gift.restored', coffee.id, null],
    ]);
    for (const id of [coffee.id, uuidV7()])
      expect((await restore(juliana.cookie, weddingId, id).expect(404)).body.error).toBe(
        'TRASH_ITEM_NOT_FOUND',
      );
  });

  it('Lista de presentes RN02 - o presente restaurado volta com a foto', async () => {
    const { weddingId, ana } = await couple();
    const imageId = await readyImage(weddingId);
    const gift = await create(ana.cookie, weddingId, 'Com foto', { imageId });
    await remove(ana.cookie, weddingId, gift.id).expect(204);

    await restore(ana.cookie, weddingId, gift.id).expect(200);

    expect(await listed(ana.cookie, weddingId)).toEqual([
      expect.objectContaining({ id: gift.id, image: expect.objectContaining({ id: imageId }) }),
    ]);
  });

  it('RN03 e RN07 - restaurar com 100 na lista: GIFT_LIMIT_REACHED, e o presente fica na lixeira', async () => {
    const { weddingId, ana } = await couple();
    const gift = await create(ana.cookie, weddingId, 'O que saiu');
    await remove(ana.cookie, weddingId, gift.id).expect(204);
    await db.gift.createMany({
      data: Array.from({ length: 100 }, (_, index) => ({
        weddingId,
        kind: 'item' as const,
        title: `Presente ${index}`,
        amountCents: 1000,
        position: index + 2,
      })),
    });

    const refused = await restore(ana.cookie, weddingId, gift.id).expect(409);

    expect(refused.body.error).toBe('GIFT_LIMIT_REACHED');
    expect(await trash(ana.cookie, weddingId)).toHaveLength(1);
  });

  it('Lixeira RN08 - a Lixeira mistura grupos e presentes, do mais novo ao mais antigo; outro casamento não aparece', async () => {
    const { weddingId, ana } = await couple();
    const other = await couple();
    const foreign = await create(other.ana.cookie, other.weddingId, 'De outro');
    await remove(other.ana.cookie, other.weddingId, foreign.id).expect(204);
    const older = await create(ana.cookie, weddingId, 'Mais antigo');
    const newer = await create(ana.cookie, weddingId, 'Mais novo');
    await db.gift.update({ where: { id: older.id }, data: { deletedAt: daysAgo(3) } });
    await db.gift.update({ where: { id: newer.id }, data: { deletedAt: daysAgo(1) } });
    const party = await db.party.create({
      data: {
        weddingId,
        name: 'Família Moreira',
        linkToken: randomBytes(16).toString('base64url'),
        deletedAt: daysAgo(2),
      },
    });

    expect((await trash(ana.cookie, weddingId)).map((item) => item.id)).toEqual([
      newer.id,
      party.id,
      older.id,
    ]);
    await restore(ana.cookie, weddingId, foreign.id).expect(404);
  });

  it('RN07, RN02 e Lixeira RN10 - o expurgo apaga depois de 30 dias, solta a foto, mantém os informados e não roda no bloqueado', async () => {
    const { weddingId, ana } = await couple();
    const blocked = await couple();
    const image = await readyImage(weddingId);
    const old = await create(ana.cookie, weddingId, 'Antigo', { imageId: image });
    const recent = await create(ana.cookie, weddingId, 'No prazo');
    const held = await create(blocked.ana.cookie, blocked.weddingId, 'Do bloqueado');
    const declared = await declare(weddingId, old);
    await db.gift.update({ where: { id: old.id }, data: { deletedAt: daysAgo(32) } });
    await db.gift.update({ where: { id: recent.id }, data: { deletedAt: daysAgo(29) } });
    await db.gift.update({ where: { id: held.id }, data: { deletedAt: daysAgo(32) } });
    await db.wedding.update({
      where: { id: blocked.weddingId },
      data: { blockedAt: new Date() },
    });
    // Na lixeira, a foto segue em uso.
    expect((await db.siteImage.findUniqueOrThrow({ where: { id: image } })).unusedSince).toBeNull();

    const counts = await worker.get(PurgeTrash).execute({ now: new Date() });

    expect(counts.gifts).toBeGreaterThanOrEqual(1);
    const left = await db.gift.findMany({
      where: { id: { in: [old.id, recent.id, held.id] } },
      select: { id: true },
    });
    expect(left.map((gift) => gift.id).sort()).toEqual([recent.id, held.id].sort());
    expect(await db.declaredGift.findUniqueOrThrow({ where: { id: declared.id } })).toMatchObject({
      giftId: null,
      giftTitle: 'Antigo',
    });
    expect((await db.siteImage.findUniqueOrThrow({ where: { id: image } })).unusedSince).toEqual(
      expect.any(Date),
    );
  });

  it('RN04 - quem é de fora não restaura: o casamento não existe, e o presente fica na lixeira', async () => {
    const { weddingId, ana } = await couple();
    const gift = await create(ana.cookie, weddingId, 'Um');
    await remove(ana.cookie, weddingId, gift.id).expect(204);
    const stranger = await signedInUser({ app });

    const refused = await restore(stranger.cookie, weddingId, gift.id).expect(404);

    expect(refused.body.error).toBe('WEDDING_NOT_FOUND');
    expect(await trash(ana.cookie, weddingId)).toHaveLength(1);
  });

  it('RN09 e Backoffice - acesso RN08 - bloqueado, exclusão agendada e Ver como o casal não removem nem restauram', async () => {
    const { weddingId, ana } = await couple();
    const gift = await create(ana.cookie, weddingId, 'Um');
    const gone = await create(ana.cookie, weddingId, 'Dois');
    await remove(ana.cookie, weddingId, gone.id).expect(204);
    const staff = await staffUser({ app, role: 'admin' });
    await post(`/v1/admin/weddings/${weddingId}/support-sessions`, staff.cookie, {
      reason: 'Casal pediu ajuda com a lixeira.',
    }).expect(201);
    expect((await remove(staff.cookie, weddingId, gift.id).expect(403)).body.error).toBe(
      'SUPPORT_READ_ONLY',
    );
    expect(await trash(staff.cookie, weddingId)).toHaveLength(1);

    await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
    await remove(ana.cookie, weddingId, gift.id).expect(403);
    await restore(ana.cookie, weddingId, gone.id).expect(403);
    await db.wedding.update({
      where: { id: weddingId },
      data: { blockedAt: null, deletionScheduledFor: new Date(Date.now() + 5 * DAY) },
    });
    await remove(ana.cookie, weddingId, gift.id).expect(409);
    await restore(ana.cookie, weddingId, gone.id).expect(409);
  });
});
