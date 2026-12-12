import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { siteImageKeys } from '@/modules/site/domain/site-image';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '@/shared/storage/application/object-storage.port';
import { PurgeOwnerlessWeddings } from '@/modules/access/application/weddings/purge-ownerless-weddings.use-case';
import { EmailDeliveryFailures } from '@/shared/email/application/email-delivery-failures';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { seedInvitation } from '../support/factories/invitations';
import { messageText, waitForInbox } from '../support/harness/mailpit';
import { seedReferrer } from '../support/factories/referrers';
import { openSession } from '../support/harness/sessions';
import { seedReferrerWedding, seedWedding } from '../support/factories/weddings';

const day = 24 * 60 * 60 * 1000;
const APP_ORIGIN = 'http://localhost:5173';

describe('Expurgo do casamento sem dono (RN13 de Convites; decisões 136 e 180; banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  let purge: PurgeOwnerlessWeddings;

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
    purge = worker.get(PurgeOwnerlessWeddings);
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  // Cada caso numa data própria e distante, para não pegar casamentos dos outros testes.
  async function ownerlessWedding({
    lastActivityAt,
    status = 'awaiting_couple',
  }: {
    lastActivityAt: Date;
    status?: 'draft' | 'awaiting_couple';
  }) {
    const { userId } = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const { weddingId } = await seedReferrerWedding({ db, referrerUserId: userId, status });
    await db.wedding.update({ where: { id: weddingId }, data: { lastActivityAt } });
    const creator = await db.user.findUniqueOrThrow({ where: { id: userId } });
    return { weddingId, referrerUserId: userId, creator };
  }

  it('decisão 180 e Novo casamento RN10 - 30 dias antes da data do expurgo, avisa o indicador (e-mail 6, com o detalhe do casamento) e registra no log', async () => {
    const lastActivityAt = new Date('2021-01-10T12:00:00Z');
    const { weddingId, creator } = await ownerlessWedding({ lastActivityAt });
    const now = new Date(new Date('2021-07-10T12:00:00Z').getTime() - 30 * day);

    await purge.execute({ now });

    const wedding = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    expect(wedding.purgeNoticeSentAt).toEqual(now);
    expect(wedding.status).toBe('awaiting_couple');
    const [message] = await waitForInbox({ to: creator.email! });
    expect(message?.Subject).toBe('O casamento de Fernanda e João será excluído em 30 dias');
    // Novo casamento pelo cerimonialista RN10: Abrir o casamento leva ao detalhe
    // na Área do cerimonialista.
    expect(await messageText({ id: message.ID })).toContain(
      `Abrir o casamento: http://localhost:5173/cerimonialista?casamento=${weddingId}`,
    );
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'wedding.purge_notice_sent', weddingId },
    });
  });

  it('decisão 180 - com o aviso no prazo, na data vira lápide: filhas apagadas, endereço livre, indicador mantido', async () => {
    const lastActivityAt = new Date('2020-01-10T12:00:00Z');
    const purgeDate = new Date('2020-07-10T12:00:00Z');
    const { weddingId, referrerUserId } = await ownerlessWedding({ lastActivityAt });
    await seedInvitation({
      db,
      weddingId,
      kind: 'couple',
      email: null,
      invitedByUserId: referrerUserId,
    });
    await db.wedding.update({
      where: { id: weddingId },
      data: { purgeNoticeSentAt: new Date(purgeDate.getTime() - 30 * day) },
    });
    const before = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });

    await purge.execute({ now: new Date(purgeDate.getTime() - 1000) });
    expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status).toBe(
      'awaiting_couple',
    );
    await purge.execute({ now: purgeDate });

    const tombstone = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    expect(tombstone).toMatchObject({
      id: weddingId,
      status: 'purged',
      purgedAt: purgeDate,
      slug: null,
      city: null,
      state: null,
      timezone: null,
      eventDate: null,
      createdByUserId: null,
      signupSource: null,
      referrerId: before.referrerId,
      referralSource: 'created_by_planner',
      createdAt: before.createdAt,
    });
    expect(await db.partner.count({ where: { weddingId } })).toBe(0);
    expect(await db.membership.count({ where: { weddingId } })).toBe(0);
    expect(await db.accessInvitation.count({ where: { weddingId } })).toBe(0);
    const log = await db.applicationLog.findFirstOrThrow({
      where: { action: 'wedding.purged', weddingId },
    });
    expect(log.data).toEqual({ reason: 'ownerless_inactive', status: 'awaiting_couple' });
    expect(await db.wedding.count({ where: { slug: before.slug } })).toBe(0);
  });

  it('decisão 180 - com o aviso atrasado, espera os 30 dias prometidos no e-mail', async () => {
    const lastActivityAt = new Date('2019-01-10T12:00:00Z');
    const purgeDate = new Date('2019-07-10T12:00:00Z');
    const { weddingId } = await ownerlessWedding({ lastActivityAt });
    const noticeSentAt = new Date(purgeDate.getTime() + 5 * day);
    await db.wedding.update({
      where: { id: weddingId },
      data: { purgeNoticeSentAt: noticeSentAt },
    });

    await purge.execute({ now: new Date(purgeDate.getTime() + 20 * day) });
    expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status).toBe(
      'awaiting_couple',
    );
    await purge.execute({ now: new Date(noticeSentAt.getTime() + 30 * day) });
    expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status).toBe(
      'purged',
    );
  });

  it('decisão 180(8) - se o worker desistir do e-mail 6, a marca do aviso é desfeita e registrada', async () => {
    const lastActivityAt = new Date('2016-01-10T12:00:00Z');
    const { weddingId } = await ownerlessWedding({ lastActivityAt });
    const now = new Date(new Date('2016-07-10T12:00:00Z').getTime() - 30 * day);
    await purge.execute({ now });
    expect(
      (await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).purgeNoticeSentAt,
    ).toEqual(now);

    // O processador da fila avisa assim depois da última tentativa (testado no unitário dele).
    await worker.get(EmailDeliveryFailures).gaveUp({
      tag: { kind: 'purge_notice', data: { weddingId, noticeSentAt: now.toISOString() } },
    });

    expect(
      (await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).purgeNoticeSentAt,
    ).toBeNull();
    await db.applicationLog.findFirstOrThrow({
      where: { action: 'wedding.purge_notice_failed', weddingId },
    });
  });

  it('RN13 (decisão 102) - rascunho sem dono também expira: aviso aos 30 dias e exclusão aos 6 meses', async () => {
    const lastActivityAt = new Date('2015-01-10T12:00:00Z');
    const purgeDate = new Date('2015-07-10T12:00:00Z');
    const { weddingId, creator } = await ownerlessWedding({ lastActivityAt, status: 'draft' });
    const noticeAt = new Date(purgeDate.getTime() - 30 * day);

    await purge.execute({ now: noticeAt });

    const noticed = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    expect(noticed).toMatchObject({ status: 'draft', purgeNoticeSentAt: noticeAt });
    const [message] = await waitForInbox({ to: creator.email! });
    expect(message?.Subject).toBe('O casamento de Fernanda e João será excluído em 30 dias');

    await purge.execute({ now: new Date(purgeDate.getTime() - 1000) });
    expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status).toBe('draft');
    await purge.execute({ now: purgeDate });

    expect(await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).toMatchObject({
      status: 'purged',
      purgedAt: purgeDate,
    });
    const log = await db.applicationLog.findFirstOrThrow({
      where: { action: 'wedding.purged', weddingId },
    });
    expect(log.data).toEqual({ reason: 'ownerless_inactive', status: 'draft' });
  });

  // Toda tabela com wedding_id: ou o expurgo a apaga, ou ela fica de propósito.
  // Tabela nova do casamento faz o primeiro caso falhar até entrar numa das listas
  // (e, se for apagada, no cenário do segundo caso).
  const PURGED_TABLES = [
    'event_staff_accesses',
    'event_staff_invite_sends',
    'seating_tables',
    'access_invitations',
    'billing_notice_logs',
    'declared_gifts',
    'gifts',
    'guest_responses',
    'guest_tags',
    'guests',
    'memberships',
    'message_templates',
    'notification_email_states',
    'notification_preferences',
    'notifications',
    'parties',
    'partners',
    'party_deliveries',
    'party_tags',
    'pix_key_cancel_tokens',
    'pix_key_notices',
    'pix_keys',
    'rsvp_submissions',
    'section_contents',
    'sections',
    'site_images',
    'site_preview_tokens',
    'tags',
    'wedding_stats',
  ];
  // O log fica pelo prazo próprio (Modelo de Dados, Expurgo). Os registros de
  // dinheiro e do Backoffice da F3 ficam apontando para a lápide (Retenção RN03).
  const KEPT_TABLES = [
    'alerts',
    'application_logs',
    'commissions',
    'courtesy_extensions',
    'gateway_customers',
    'payments',
    'support_sessions',
  ];

  it('decisão 207(17) - toda tabela com wedding_id é apagada pelo expurgo ou fica de propósito', async () => {
    const rows = await db.$queryRaw<{ table_name: string }[]>`
      SELECT table_name::text FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'wedding_id'
      ORDER BY table_name`;

    expect(rows.map((row) => row.table_name)).toEqual([...PURGED_TABLES, ...KEPT_TABLES].sort());
  });

  it('decisão 207(17) e S4 RN11 - o expurgo apaga a lista, os números e as imagens com os arquivos, e só deste casamento', async () => {
    const storage = worker.get<ObjectStorage>(OBJECT_STORAGE);
    async function seedWeddingData(weddingId: string) {
      const party = await db.party.create({
        data: {
          weddingId,
          name: 'Família Moreira',
          linkToken: randomBytes(16).toString('base64url'),
        },
      });
      const luiz = await db.guest.create({
        data: { weddingId, partyId: party.id, name: 'Luiz Moreira' },
      });
      await db.guest.create({
        data: { weddingId, partyId: party.id, name: 'Célia Moreira', deletedAt: new Date() },
      });
      await db.party.update({ where: { id: party.id }, data: { contactGuestId: luiz.id } });
      const tag = await db.tag.create({ data: { weddingId, name: 'Igreja' } });
      await db.partyTag.create({ data: { weddingId, partyId: party.id, tagId: tag.id } });
      await db.guestTag.create({ data: { weddingId, guestId: luiz.id, tagId: tag.id } });
      const imageId = uuidV7();
      const keyToken = randomBytes(16).toString('hex');
      const keys = siteImageKeys({ keyToken });
      await db.siteImage.create({
        data: {
          id: imageId,
          keyToken,
          weddingId,
          status: 'ready',
          storageKey: keys.display,
          thumbKey: keys.thumb,
          ogKey: keys.og,
          sizeBytes: 3,
          width: 2560,
          height: 1707,
          readyAt: new Date(),
        },
      });
      const owner = await db.membership.findFirstOrThrow({ where: { weddingId } });
      const body = Buffer.from('jpg');
      await storage.put({ bucket: 'private', key: keys.original, body, contentType: 'image/jpeg' });
      for (const key of [keys.display, keys.thumb, keys.og])
        await storage.put({ bucket: 'public', key, body, contentType: 'image/jpeg' });
      await db.sitePreviewToken.create({
        data: {
          weddingId,
          userId: owner.userId,
          tokenHash: randomBytes(32).toString('hex'),
          mode: 'visitor',
          expiresAt: new Date(),
        },
      });
      // As F4 e F5: histórico de respostas e de envios, mensagem pronta e notificações.
      const submission = await db.rsvpSubmission.create({
        data: {
          weddingId,
          partyId: party.id,
          actor: 'party',
          signedByGuestId: luiz.id,
          confirmedCount: 1,
          declinedCount: 0,
        },
      });
      await db.guestResponse.create({
        data: {
          weddingId,
          guestId: luiz.id,
          partyId: party.id,
          submissionId: submission.id,
          status: 'confirmed',
          signedByGuestId: luiz.id,
          actor: 'party',
        },
      });
      await db.partyDelivery.create({
        data: { weddingId, partyId: party.id, kind: 'invite', channel: 'whatsapp' },
      });
      await db.messageTemplate.create({
        data: { weddingId, kind: 'invite', body: 'Oi, {nome_do_grupo}! {link}' },
      });
      await db.notification.create({
        data: {
          userId: owner.userId,
          weddingId,
          type: 'rsvp',
          groupKey: `rsvp:${weddingId}`,
          payload: [{ partyId: party.id, name: party.name, confirmed: 1, declined: 0 }],
        },
      });
      await db.notificationPreference.create({
        data: { userId: owner.userId, weddingId, type: 'rsvp', email: 'immediate' },
      });
      await db.notificationEmailState.create({
        data: { userId: owner.userId, weddingId, emailedThrough: new Date() },
      });
      // F3: um aviso de saída do ar já mandado (Retenção RN03).
      await db.billingNoticeLog.create({
        data: { weddingId, notice: 'end_date_in_7_days', endDate: new Date('2015-02-14') },
      });
      // F7: a chave Pix com um link de cancelar, um presente com foto e um informado.
      const pixKey = await db.pixKey.create({
        data: {
          weddingId,
          keyType: 'email',
          kind: 'first',
          keyEncrypted: 'cifrado',
          keyHash: randomUUID(),
          keyMasked: 'ana***@gmail.com',
          holderName: 'Ana Beatriz Moreira',
          city: 'Campinas',
          status: 'active',
          requestedByUserId: owner.userId,
        },
      });
      await db.pixKeyCancelToken.create({
        data: { weddingId, pixKeyId: pixKey.id, userId: owner.userId, tokenHash: randomUUID() },
      });
      await db.pixKeyNotice.create({
        data: {
          weddingId,
          recipientUserId: owner.userId,
          kind: 'first_confirm',
          messageEncrypted: 'cifrado',
        },
      });
      const gift = await db.gift.create({
        data: {
          weddingId,
          kind: 'item',
          title: 'Jogo de panelas',
          amountCents: 45_000,
          imageId,
          position: 1,
        },
      });
      await db.declaredGift.create({
        data: {
          weddingId,
          giftId: gift.id,
          giftTitle: gift.title,
          partyId: party.id,
          signedByGuestId: luiz.id,
          amountCents: 45_000,
          message: 'Aproveitem muito!',
          idempotencyKey: randomUUID(),
          requestHash: 'corpo',
        },
      });
      // F9: uma mesa com alguém nela e um convite da equipe do evento.
      const table = await db.seatingTable.create({
        data: { weddingId, name: 'Mesa 1', seats: 8 },
      });
      await db.guest.update({ where: { id: luiz.id }, data: { seatingTableId: table.id } });
      await db.eventStaffAccess.create({
        data: {
          weddingId,
          email: 'carla@exemplo.kore.local',
          grantedByUserId: owner.userId,
          tokenHash: randomUUID(),
          expiresAt: new Date(),
        },
      });
      await db.eventStaffInviteSend.create({
        data: { id: uuidV7(), weddingId, senderUserId: owner.userId },
      });
      await db.wedding.update({
        where: { id: weddingId },
        data: {
          rsvpDeadline: new Date('2014-10-15'),
          songQuestionEnabled: true,
          songQuestionText: 'Qual música não pode faltar?',
          contactEmail: 'casal@exemplo.kore.local',
          contactWhatsapp: '+5519998763310',
          coverImageId: imageId,
          siteUpdatedAt: new Date(),
          appearanceSetAt: new Date(),
          primaryColor: '#566C4B',
        },
      });
      return keys;
    }
    async function stored(keys: ReturnType<typeof siteImageKeys>) {
      return [
        await storage.head({ bucket: 'private', key: keys.original }),
        ...(await Promise.all(
          [keys.display, keys.thumb, keys.og].map((key) => storage.head({ bucket: 'public', key })),
        )),
      ].filter(Boolean).length;
    }
    async function counts(weddingId: string) {
      const result: Record<string, number> = {};
      for (const table of PURGED_TABLES) {
        const [{ count }] = await db.$queryRawUnsafe<{ count: number }[]>(
          `SELECT count(*)::int AS count FROM "${table}" WHERE wedding_id = $1::uuid`,
          weddingId,
        );
        result[table] = count;
      }
      return result;
    }
    const lastActivityAt = new Date('2014-01-10T12:00:00Z');
    const purgeDate = new Date('2014-07-10T12:00:00Z');
    const { weddingId, referrerUserId } = await ownerlessWedding({
      lastActivityAt,
      status: 'draft',
    });
    await seedInvitation({
      db,
      weddingId,
      kind: 'couple',
      email: null,
      invitedByUserId: referrerUserId,
    });
    const keys = await seedWeddingData(weddingId);
    await db.wedding.update({
      where: { id: weddingId },
      data: { purgeNoticeSentAt: new Date(purgeDate.getTime() - 30 * day) },
    });
    const ana = (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
    const other = await seedWedding({ db, ownerId: ana });
    const otherKeys = await seedWeddingData(other.weddingId);
    const otherBefore = await counts(other.weddingId);
    // Cada tabela apagada tem linha no cenário: o caso prova o expurgo de todas.
    expect(Object.entries(await counts(weddingId)).filter(([, count]) => count === 0)).toEqual([]);
    expect(await stored(keys)).toBe(4);

    await purge.execute({ now: purgeDate });

    expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status).toBe(
      'purged',
    );
    expect(Object.values(await counts(weddingId)).every((count) => count === 0)).toBe(true);
    // A lápide fica sem contato, aparência nem capa (Imagens do site RN11).
    expect(await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).toMatchObject({
      contactEmail: null,
      contactWhatsapp: null,
      coverImageId: null,
      siteUpdatedAt: null,
      fontPairKey: null,
      starterPaletteKey: null,
      primaryColor: null,
      accentColor: null,
      backgroundMode: null,
      appearanceSetAt: null,
      rsvpDeadline: null,
      songQuestionEnabled: false,
      songQuestionText: null,
    });
    expect(await stored(keys)).toBe(0);
    expect(await counts(other.weddingId)).toEqual(otherBefore);
    expect(await stored(otherKeys)).toBe(4);
  });

  it('Casamento bloqueado RN06 e decisão 86 - o sem dono bloqueado não recebe o aviso nem é expurgado; desbloqueado, volta à rotina', async () => {
    const admin = (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
    const quiet = await ownerlessWedding({ lastActivityAt: new Date('2013-01-10T12:00:00Z') });
    await db.wedding.update({
      where: { id: quiet.weddingId },
      data: { blockedAt: new Date('2013-02-01T12:00:00Z'), blockedByUserId: admin },
    });
    const noticed = await ownerlessWedding({ lastActivityAt: new Date('2012-01-10T12:00:00Z') });
    await db.wedding.update({
      where: { id: noticed.weddingId },
      data: {
        blockedAt: new Date('2012-06-10T12:00:00Z'),
        blockedByUserId: admin,
        purgeNoticeSentAt: new Date('2012-06-10T12:00:00Z'),
      },
    });

    await purge.execute({
      now: new Date(new Date('2013-07-10T12:00:00Z').getTime() - 30 * day),
    });
    await purge.execute({ now: new Date('2012-08-01T12:00:00Z') });

    expect(await db.wedding.findUniqueOrThrow({ where: { id: quiet.weddingId } })).toMatchObject({
      status: 'awaiting_couple',
      purgeNoticeSentAt: null,
    });
    expect((await db.wedding.findUniqueOrThrow({ where: { id: noticed.weddingId } })).status).toBe(
      'awaiting_couple',
    );
    expect(
      await db.applicationLog.count({
        where: {
          weddingId: { in: [quiet.weddingId, noticed.weddingId] },
          action: { in: ['wedding.purge_notice_sent', 'wedding.purged'] },
        },
      }),
    ).toBe(0);

    // RN08: desbloquear devolve o casamento à rotina na rodada seguinte.
    await db.wedding.update({
      where: { id: noticed.weddingId },
      data: { blockedAt: null, blockedByUserId: null },
    });
    await purge.execute({ now: new Date('2012-08-02T12:00:00Z') });
    expect((await db.wedding.findUniqueOrThrow({ where: { id: noticed.weddingId } })).status).toBe(
      'purged',
    );
  });

  it('RN13 - casamento com dono nunca entra, mesmo parado', async () => {
    const ana = (await db.user.create({ data: { email: `${randomUUID()}@kore.local` } })).id;
    const { weddingId } = await seedWedding({ db, ownerId: ana });
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        lastActivityAt: new Date('2018-01-10T12:00:00Z'),
        purgeNoticeSentAt: new Date('2018-06-10T12:00:00Z'),
      },
    });

    await purge.execute({ now: new Date('2019-01-01T00:00:00Z') });

    expect((await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).status).toBe('draft');
  });

  it('decisões 136 e 180 - o indicador abrir o casamento conta como atividade e zera o aviso', async () => {
    const { weddingId, referrerUserId } = await ownerlessWedding({
      lastActivityAt: new Date('2017-01-10T12:00:00Z'),
    });
    await db.wedding.update({
      where: { id: weddingId },
      data: { purgeNoticeSentAt: new Date('2017-06-10T12:00:00Z') },
    });
    const cookie = await openSession({ app, userId: referrerUserId });

    await request(app.getHttpServer())
      .get(`/v1/weddings/${weddingId}/memberships`)
      .set('Cookie', cookie)
      .expect(200);

    const wedding = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    expect(wedding.purgeNoticeSentAt).toBeNull();
    expect(wedding.lastActivityAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('decisão 180 - gerar o link do casal também zera o aviso', async () => {
    const { weddingId, referrerUserId } = await ownerlessWedding({
      lastActivityAt: new Date(Date.now() - 10 * 60 * 1000),
    });
    await db.wedding.update({ where: { id: weddingId }, data: { purgeNoticeSentAt: new Date() } });
    const cookie = await openSession({ app, userId: referrerUserId });

    await request(app.getHttpServer())
      .post(`/v1/weddings/${weddingId}/access-invitations`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send({ kind: 'couple' })
      .expect(201);

    expect(
      (await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).purgeNoticeSentAt,
    ).toBeNull();
  });
});
