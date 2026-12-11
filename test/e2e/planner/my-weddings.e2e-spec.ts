import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { createTestApp } from '../support/harness/create-test-app';
import { seedReferrer } from '../support/factories/referrers';
import { openSession, signedInUser } from '../support/harness/sessions';
import { seedReferrerWedding, seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const DAY_MS = 86_400_000;

/**
 * Meus casamentos e alertas (F6, C2), com o banco real e o kore_app: a lista
 * só com os vínculos de colaboradora, os testes de isolamento do mapa das
 * leituras fora da RLS por casamento (decisão 224), os alertas contados na
 * leitura e o detalhe com o link do casal decifrado só para quem o gerou.
 */
describe('Meus casamentos e alertas (banco real; decisões 223 e 224)', () => {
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
  const list = (cookie: string) => http().get('/v1/me/weddings').set('Cookie', cookie);
  const detail = (cookie: string, weddingId: string) =>
    http().get(`/v1/me/weddings/${weddingId}`).set('Cookie', cookie);
  const dayIn = (days: number) =>
    localDate({ at: new Date(Date.now() + days * DAY_MS), timezone: 'America/Sao_Paulo' });
  const asDate = (day: string) => new Date(`${day}T00:00:00Z`);

  async function juliana() {
    const { userId } = await seedReferrer({ db, kind: 'planner', name: 'Juliana Prado' });
    const cookie = await openSession({ app, userId });
    const referrer = await db.referrer.findUniqueOrThrow({ where: { userId } });
    return { userId, cookie, referrerId: referrer.id };
  }

  /** Casamento de um casal em que ela colabora; pelo link dela, quando `viaLink`. */
  async function coupleWedding({
    plannerId,
    referrerId = null,
  }: {
    plannerId: string;
    referrerId?: string | null;
  }) {
    const ana = await signedInUser({ app, name: 'Ana Beatriz' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [plannerId],
    });
    if (referrerId)
      await db.wedding.update({
        where: { id: weddingId },
        data: { referrerId, referralSource: 'referral_link' },
      });
    return { weddingId, ana };
  }

  async function parties(
    weddingId: string,
    statuses: ('not_sent' | 'sent')[],
    { deletedAt = null }: { deletedAt?: Date | null } = {},
  ) {
    for (const deliveryStatus of statuses)
      await db.party.create({
        data: {
          weddingId,
          name: 'Família',
          linkToken: randomBytes(16).toString('base64url'),
          deliveryStatus,
          deletedAt,
        },
      });
  }

  describe('GET /v1/me/weddings (RN01 a RN07)', () => {
    it('RN01 - só os vínculos de colaboradora; o casamento próprio, o de outra assessoria, o de quem saiu, o removido e o expurgado não entram', async () => {
      const planner = await juliana();
      const created = await seedReferrerWedding({
        db,
        referrerUserId: planner.userId,
        status: 'awaiting_couple',
      });
      const viaLink = await coupleWedding({
        plannerId: planner.userId,
        referrerId: planner.referrerId,
      });
      const invited = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({
        where: { id: invited.weddingId },
        data: { eventDate: asDate('2027-01-30'), status: 'published' },
      });
      await db.wedding.update({
        where: { id: created.weddingId },
        data: { eventDate: asDate('2027-03-20') },
      });
      // Fora da lista:
      await seedWedding({ db, ownerId: planner.userId });
      const other = await seedReferrer({ db, kind: 'planner', name: 'Clara Dias' });
      await seedReferrerWedding({ db, referrerUserId: other.userId });
      const left = await coupleWedding({ plannerId: planner.userId });
      await db.membership.updateMany({
        where: { weddingId: left.weddingId, userId: planner.userId },
        data: { removedAt: new Date() },
      });
      const purged = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({
        where: { id: purged.weddingId },
        data: { status: 'purged', purgedAt: new Date() },
      });

      const response = await list(planner.cookie).expect(200);

      expect(response.body.weddings).toEqual([
        {
          weddingId: invited.weddingId,
          partnerNames: ['Ana', 'Marcos'],
          eventDate: '2027-01-30',
          city: 'Campinas',
          state: 'SP',
          status: 'published',
          rsvpPercent: 0,
          guestsTotal: 0,
          origin: 'couple_invite',
          createdByMe: false,
          deletionSource: null,
          deletionHold: null,
          // Comissões RN08: sem Pix pendente.
          awaitingPayment: false,
          // RN15: fora da janela do evento.
          eventDayWindow: null,
        },
        expect.objectContaining({
          weddingId: created.weddingId,
          partnerNames: ['Fernanda', 'João'],
          eventDate: '2027-03-20',
          status: 'awaiting_couple',
          origin: 'created_by_me',
          createdByMe: true,
        }),
        expect.objectContaining({
          weddingId: viaLink.weddingId,
          eventDate: null,
          origin: 'referral_link',
          createdByMe: false,
          deletionSource: null,
          deletionHold: null,
        }),
      ]);
      expect(response.body.summary).toEqual({
        active: 3,
        awaitingCouple: 1,
        // Comissões RN08: nenhum Pix pendente e nenhuma comissão disponível.
        awaitingPayment: 0,
        commissionAvailableCents: 0,
      });
    });

    it('RN05 e RN06 - os alertas: respostas pendentes com prazo em 7 dias e convites não enviados a 90 dias; só os nomes do casal', async () => {
      const planner = await juliana();
      const pendente = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({
        where: { id: pendente.weddingId },
        data: {
          status: 'published',
          rsvpDeadline: asDate(dayIn(3)),
          eventDate: asDate(dayIn(200)),
        },
      });
      await db.weddingStats.update({
        where: { weddingId: pendente.weddingId },
        data: { guestsTotal: 120, pending: 49, confirmed: 60, declined: 11 },
      });
      const quarenta = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({
        where: { id: quarenta.weddingId },
        data: {
          status: 'published',
          rsvpDeadline: asDate(dayIn(3)),
          eventDate: asDate(dayIn(200)),
        },
      });
      await db.weddingStats.update({
        where: { weddingId: quarenta.weddingId },
        data: { guestsTotal: 120, pending: 48 },
      });
      const naoEnviado = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({
        where: { id: naoEnviado.weddingId },
        data: { status: 'published', eventDate: asDate(dayIn(30)) },
      });
      await parties(naoEnviado.weddingId, ['not_sent', 'not_sent', 'not_sent']);
      const vinte = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({
        where: { id: vinte.weddingId },
        data: { status: 'published', eventDate: asDate(dayIn(30)) },
      });
      await parties(vinte.weddingId, ['not_sent', 'sent', 'sent', 'sent', 'sent']);

      const { body } = await list(planner.cookie).expect(200);

      expect(body.alerts).toEqual({
        pendingResponses: [
          {
            weddingId: pendente.weddingId,
            partnerNames: ['Ana', 'Marcos'],
            rsvpDeadline: dayIn(3),
          },
        ],
        invitationsNotSent: [
          {
            weddingId: naoEnviado.weddingId,
            partnerNames: ['Ana', 'Marcos'],
            eventDate: dayIn(30),
          },
        ],
      });
    });

    it('RN01 - o casamento que veio pelo link dela, sem vínculo de colaboradora, não entra', async () => {
      const planner = await juliana();
      const { id: biancaId } = await db.user.create({
        data: { email: `bianca.${randomBytes(6).toString('hex')}@kore.local`, name: 'Bianca' },
      });
      const { weddingId } = await seedWedding({ db, ownerId: biancaId });
      await db.wedding.update({
        where: { id: weddingId },
        data: { referrerId: planner.referrerId, referralSource: 'referral_link' },
      });

      const { body } = await list(planner.cookie).expect(200);

      expect(body.weddings).toEqual([]);
      expect((await detail(planner.cookie, weddingId).expect(404)).body.error).toBe(
        'WEDDING_NOT_FOUND',
      );
    });

    it('RN02 (decisão 308(2)) - hoje e futuro primeiro, em ordem crescente; depois o passado, do mais recente; sem data no fim', async () => {
      const planner = await juliana();
      const dated = async (
        eventDay: string | null,
        status: 'published' | 'post_event' | 'expired' | 'draft',
      ) => {
        const { weddingId } = await coupleWedding({ plannerId: planner.userId });
        await db.wedding.update({
          where: { id: weddingId },
          data: { status, eventDate: eventDay ? asDate(eventDay) : null },
        });
        return weddingId;
      };
      const expired = await dated(dayIn(-400), 'expired');
      const future = await dated(dayIn(60), 'published');
      const postEvent = await dated(dayIn(-10), 'post_event');
      const noDate = await dated(null, 'draft');
      const today = await dated(dayIn(0), 'published');

      const { body } = await list(planner.cookie).expect(200);

      expect((body.weddings as { weddingId: string }[]).map((row) => row.weddingId)).toEqual([
        today,
        future,
        postEvent,
        expired,
        noDate,
      ]);
    });

    it('RN06 - o grupo na lixeira não conta no alerta de convites', async () => {
      const planner = await juliana();
      const { weddingId } = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({
        where: { id: weddingId },
        data: { status: 'published', eventDate: asDate(dayIn(30)) },
      });
      // 8 de 40 ativos não enviados (exatamente 20%, não acende); com o da
      // lixeira contado seriam 9 de 41 (acenderia).
      await parties(weddingId, [
        ...Array.from({ length: 8 }, () => 'not_sent' as const),
        ...Array.from({ length: 32 }, () => 'sent' as const),
      ]);
      await parties(weddingId, ['not_sent'], { deletedAt: new Date() });

      const { body } = await list(planner.cookie).expect(200);

      expect(body.alerts.invitationsNotSent).toEqual([]);
    });

    it('revisão C2-8 - ler o painel e o detalhe não é atividade do casamento', async () => {
      const planner = await juliana();
      const { weddingId } = await seedReferrerWedding({ db, referrerUserId: planner.userId });
      const before = new Date('2026-09-01T00:00:00Z');
      await db.wedding.update({ where: { id: weddingId }, data: { lastActivityAt: before } });

      await list(planner.cookie).expect(200);
      await detail(planner.cookie, weddingId).expect(200);

      expect(
        (await db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).lastActivityAt,
      ).toEqual(before);
    });

    it('decisão 224(3) - sem o perfil de cerimonialista: 403 PROFILE_NOT_OWNED', async () => {
      const ana = await signedInUser({ app });
      const inactive = await seedReferrer({
        db,
        kind: 'planner',
        name: 'Juliana Prado',
        status: 'inactive',
      });

      expect((await list(ana.cookie).expect(403)).body.error).toBe('PROFILE_NOT_OWNED');
      const cookie = await openSession({ app, userId: inactive.userId });
      expect((await list(cookie).expect(403)).body.error).toBe('PROFILE_NOT_OWNED');
    });
  });

  describe('GET /v1/me/weddings/{id} (RN08 e RN09)', () => {
    it('RN09 - o casamento criado por ela, com o link do casal decifrado para quem o gerou; no-store', async () => {
      const planner = await juliana();
      const { weddingId } = await seedReferrerWedding({ db, referrerUserId: planner.userId });
      const generated = await http()
        .post(`/v1/weddings/${weddingId}/access-invitations`)
        .set('Cookie', planner.cookie)
        .set('Origin', APP_ORIGIN)
        .send({ kind: 'couple' })
        .expect(201);
      const link = generated.body.invitations[0] as { id: string; url: string };

      const response = await detail(planner.cookie, weddingId).expect(200);

      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toMatchObject({
        weddingId,
        origin: 'created_by_me',
        createdByMe: true,
        status: 'awaiting_couple',
        slug: expect.any(String),
        stats: { guestsTotal: 0, confirmed: 0, declined: 0, pending: 0 },
        hasOwner: false,
        canEditIdentity: true,
        coupleInvitations: [
          {
            type: 'link',
            id: link.id,
            expiresAt: expect.any(String),
            state: 'active',
            url: link.url,
          },
        ],
      });
    });

    it('RN09 - o convite por e-mail mostra o e-mail e o envio; o link vencido vem sem url', async () => {
      const planner = await juliana();
      const { weddingId } = await seedReferrerWedding({ db, referrerUserId: planner.userId });
      const send = (body: Record<string, unknown>) =>
        http()
          .post(`/v1/weddings/${weddingId}/access-invitations`)
          .set('Cookie', planner.cookie)
          .set('Origin', APP_ORIGIN)
          .send(body)
          .expect(201);
      await send({ kind: 'couple', emails: ['fernanda.alves@kore.local'] });
      const link = (await send({ kind: 'couple' })).body.invitations[0] as { id: string };
      await db.accessInvitation.update({
        where: { id: link.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      const { body } = await detail(planner.cookie, weddingId).expect(200);

      expect(body.coupleInvitations).toEqual([
        {
          type: 'email',
          id: expect.any(String),
          email: 'fernanda.alves@kore.local',
          sentAt: expect.any(String),
          expiresAt: expect.any(String),
        },
        { type: 'link', id: link.id, expiresAt: expect.any(String), state: 'expired', url: null },
      ]);
    });

    it('RN08 - no casamento do casal (não criado por ela), sem convites e sem a identidade', async () => {
      const planner = await juliana();
      const { weddingId } = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({ where: { id: weddingId }, data: { timezone: 'America/Manaus' } });

      const { body } = await detail(planner.cookie, weddingId).expect(200);

      expect(body).toMatchObject({
        createdByMe: false,
        deletionSource: null,
        deletionHold: null,
        hasOwner: true,
        canEditIdentity: false,
        coupleInvitations: [],
      });
      // decisão 261(1): o vínculo ativo dela, para o "Sair do casamento".
      const mine = await db.membership.findFirstOrThrow({
        where: { weddingId, userId: planner.userId, removedAt: null },
      });
      expect(body.myMembershipId).toBe(mine.id);
      // Decisão 263: o fuso do casamento, para o "Enviado em".
      expect(body.timezone).toBe('America/Manaus');
    });

    it('Casamento bloqueado RN04 (decisão 344) - o detalhe traz o blocked; a lista segue com o status de sempre', async () => {
      const planner = await juliana();
      const { weddingId } = await coupleWedding({ plannerId: planner.userId });

      const before = (await detail(planner.cookie, weddingId).expect(200)).body as {
        blocked: boolean;
        status: string;
      };
      expect(before.blocked).toBe(false);

      await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });

      const { body } = await detail(planner.cookie, weddingId).expect(200);
      expect(body).toMatchObject({ weddingId, blocked: true, status: before.status });
      const { weddings } = (await list(planner.cookie).expect(200)).body as {
        weddings: { weddingId: string }[];
      };
      const listed = weddings.find((item) => item.weddingId === weddingId);
      expect(listed).toMatchObject({ status: before.status });
      expect(listed).not.toHaveProperty('blocked');
    });

    it('RN09 - depois do aceite do casal, o detalhe vem com dono e sem o link', async () => {
      const planner = await juliana();
      const { weddingId } = await seedReferrerWedding({ db, referrerUserId: planner.userId });
      const generated = await http()
        .post(`/v1/weddings/${weddingId}/access-invitations`)
        .set('Cookie', planner.cookie)
        .set('Origin', APP_ORIGIN)
        .send({ kind: 'couple' })
        .expect(201);
      const { url } = generated.body.invitations[0] as { url: string };
      const fernanda = await signedInUser({ app, name: 'Fernanda Alves' });
      await http()
        .post(`/v1/access-invitations/${new URL(url).pathname.split('/').pop() ?? ''}/accept`)
        .set('Cookie', fernanda.cookie)
        .set('Origin', APP_ORIGIN)
        .send({ partnerIndex: 1, myTitle: 'bride' })
        .expect(200);

      const { body } = await detail(planner.cookie, weddingId).expect(200);

      expect(body).toMatchObject({ hasOwner: true, canEditIdentity: false, coupleInvitations: [] });
      expect(JSON.stringify(body)).not.toContain(url);
    });

    it('RN01 - o expurgado: 404, mesmo com o vínculo dela', async () => {
      const planner = await juliana();
      const { weddingId } = await coupleWedding({ plannerId: planner.userId });
      await db.wedding.update({
        where: { id: weddingId },
        data: { status: 'purged', purgedAt: new Date() },
      });

      expect((await detail(planner.cookie, weddingId).expect(404)).body.error).toBe(
        'WEDDING_NOT_FOUND',
      );
    });

    it('RN01 - sem vínculo de colaboradora (outra assessoria, o casamento próprio, quem saiu): 404', async () => {
      const planner = await juliana();
      const other = await seedReferrer({ db, kind: 'planner', name: 'Clara Dias' });
      const otherWedding = await seedReferrerWedding({ db, referrerUserId: other.userId });
      const own = await seedWedding({ db, ownerId: planner.userId });
      const left = await coupleWedding({ plannerId: planner.userId });
      await db.membership.updateMany({
        where: { weddingId: left.weddingId, userId: planner.userId },
        data: { removedAt: new Date() },
      });

      for (const weddingId of [otherWedding.weddingId, own.weddingId, left.weddingId, 'nao-e-uuid'])
        expect((await detail(planner.cookie, weddingId).expect(404)).body.error).toBe(
          'WEDDING_NOT_FOUND',
        );
    });
  });
});
