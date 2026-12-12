import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { localDate } from '@/shared/kernel/time/local-date';
import { MoveToPostEvent } from '@/modules/site/application/public-site/move-to-post-event.use-case';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TZ = 'America/Sao_Paulo';
const CPF_TEXT = 'Pix para o presente: 123.456.789-09';

const day = (offset: number) =>
  localDate({ at: new Date(Date.now() + offset * DAY_MS), timezone: TZ });

/** Aviso de chave Pix no texto (RN11) e data nova que reabre o site (RN12; B10), com banco real. */
describe('Chave Pix no texto e data nova (Agradecimento RN11 e RN12)', () => {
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

  const patch = (cookie: string, weddingId: string, body: object) =>
    request(app.getHttpServer())
      .patch(`/v1/weddings/${weddingId}/site`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send(body);
  const put = (cookie: string, weddingId: string, type: string, body: object) =>
    request(app.getHttpServer())
      .put(`/v1/weddings/${weddingId}/site/sections/${type}`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send(body);
  const story = (text: string, pixKeyWarningConfirmed?: boolean) => ({
    enabled: true,
    title: 'Nossa história',
    content: { text, imageIds: [] },
    ...(pixKeyWarningConfirmed === undefined ? {} : { pixKeyWarningConfirmed }),
  });
  const logs = (weddingId: string, action: string) =>
    db.applicationLog.findMany({ where: { weddingId, action } });
  const notices = (weddingId: string) =>
    db.pixKeyNotice.findMany({ where: { weddingId, kind: 'pix_like_text' } });
  const wedding = (weddingId: string) => db.wedding.findUniqueOrThrow({ where: { id: weddingId } });

  /** Ana e Marcos donos, Juliana (cerimonialista) colaboradora. */
  async function couple(data: Parameters<typeof db.wedding.update>[0]['data'] = {}) {
    const ana = await signedInUser({ app, name: 'Ana Beatriz' });
    const marcos = await signedInUser({ app, name: 'Marcos' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    await db.membership.create({ data: { weddingId, userId: marcos.userId, role: 'owner' } });
    await db.wedding.update({
      where: { id: weddingId },
      data: {
        slug: `ana-e-marcos-${randomUUID().slice(0, 8)}`,
        status: 'published',
        publishedAt: new Date(),
        eventDate: new Date(`${day(30)}T00:00:00Z`),
        ...data,
      },
    });
    return { ana, marcos, juliana, weddingId };
  }

  describe('RN11 - chave Pix no texto', () => {
    it('RN11 - o agradecimento confirmado grava o log sem o texto e avisa só o outro dono', async () => {
      const { ana, marcos, weddingId } = await couple();

      await patch(ana.cookie, weddingId, {
        thankYouMessage: CPF_TEXT,
        pixKeyWarningConfirmed: true,
      }).expect(200);

      expect((await wedding(weddingId)).thankYouMessage).toBe(CPF_TEXT);
      const [log] = await logs(weddingId, 'site.pix_like_text_confirmed');
      expect(log).toMatchObject({ actorUserId: ana.userId, data: { fields: ['thank_you'] } });
      expect(JSON.stringify(log.data)).not.toContain('123');
      const sent = await notices(weddingId);
      expect(sent.map((notice) => notice.recipientUserId)).toEqual([marcos.userId]);
      expect(sent[0].messageEncrypted).not.toContain('Nossa');
    });

    it('RN11 - sem o sinal confirmado, salva sem log e sem aviso', async () => {
      const { ana, weddingId } = await couple();

      await patch(ana.cookie, weddingId, { thankYouMessage: CPF_TEXT }).expect(200);
      await put(ana.cookie, weddingId, 'story', story(CPF_TEXT)).expect(200);
      await put(ana.cookie, weddingId, 'story', story(CPF_TEXT, false)).expect(200);

      expect(await logs(weddingId, 'site.pix_like_text_confirmed')).toHaveLength(0);
      expect(await notices(weddingId)).toHaveLength(0);
    });

    it('RN11 - a seção de texto confirmada grava o tipo no log e avisa os dois donos quando a cerimonialista salva', async () => {
      const { ana, marcos, juliana, weddingId } = await couple();

      await put(juliana.cookie, weddingId, 'story', story(CPF_TEXT, true)).expect(200);

      const [log] = await logs(weddingId, 'site.pix_like_text_confirmed');
      expect(log).toMatchObject({ actorUserId: juliana.userId, data: { fields: ['story'] } });
      expect((await notices(weddingId)).map((notice) => notice.recipientUserId).sort()).toEqual(
        [ana.userId, marcos.userId].sort(),
      );
    });

    it('RN11 - o Salvar que falha na validação não deixa log nem aviso', async () => {
      const { ana, weddingId } = await couple();

      await patch(ana.cookie, weddingId, {
        thankYouMessage: 'a'.repeat(601),
        pixKeyWarningConfirmed: true,
      }).expect(400);
      await put(ana.cookie, weddingId, 'story', story('a'.repeat(5001), true)).expect(400);

      expect(await logs(weddingId, 'site.pix_like_text_confirmed')).toHaveLength(0);
      expect(await notices(weddingId)).toHaveLength(0);
    });

    it('RN11 - nas 48 h da troca do e-mail de acesso, confirmar é 409 e salvar sem o sinal funciona', async () => {
      const { ana, weddingId } = await couple();
      const changedAt = new Date(Date.now() - HOUR_MS);
      await db.user.update({
        where: { id: ana.userId },
        data: { accessEmailChangedAt: changedAt },
      });

      const refused = await patch(ana.cookie, weddingId, {
        thankYouMessage: CPF_TEXT,
        pixKeyWarningConfirmed: true,
      }).expect(409);
      expect(refused.body).toMatchObject({
        error: 'RECENT_ACCESS_CHANGE',
        availableAt: new Date(changedAt.getTime() + 48 * HOUR_MS).toISOString(),
      });
      await put(ana.cookie, weddingId, 'story', story(CPF_TEXT, true)).expect(409);
      expect((await wedding(weddingId)).thankYouMessage).toBeNull();
      expect(await logs(weddingId, 'site.pix_like_text_confirmed')).toHaveLength(0);
      expect(await notices(weddingId)).toHaveLength(0);

      await patch(ana.cookie, weddingId, { thankYouMessage: 'Obrigada por tudo!' }).expect(200);
      await put(ana.cookie, weddingId, 'story', story('Nossa história')).expect(200);

      await db.user.update({
        where: { id: ana.userId },
        data: { accessEmailChangedAt: new Date(Date.now() - 49 * HOUR_MS) },
      });
      await patch(ana.cookie, weddingId, {
        thankYouMessage: CPF_TEXT,
        pixKeyWarningConfirmed: true,
      }).expect(200);
      expect(await logs(weddingId, 'site.pix_like_text_confirmed')).toHaveLength(1);
    });
  });

  describe('RN12 - data nova reabre o site (B10)', () => {
    const postEvent = (extra: object = {}) =>
      couple({
        status: 'post_event',
        eventDate: new Date(`${day(-3)}T00:00:00Z`),
        rsvpDeadline: new Date(`${day(-10)}T00:00:00Z`),
        ...extra,
      });
    const payments = (weddingId: string) => db.payment.count({ where: { weddingId } });

    it('RN12 - data de amanhã volta a published, apaga o prazo vencido e devolve o prazo apagado', async () => {
      const { ana, weddingId } = await postEvent();

      const response = await patch(ana.cookie, weddingId, { eventDate: day(1) }).expect(200);

      expect(response.body).toMatchObject({ status: 'published', rsvpDeadlineCleared: day(-10) });
      const row = await wedding(weddingId);
      expect(row.status).toBe('published');
      expect(row.rsvpDeadline).toBeNull();
      const [log] = await logs(weddingId, 'wedding.reopened');
      expect(log).toMatchObject({
        actorUserId: ana.userId,
        data: { previousRsvpDeadline: day(-10) },
      });
      expect(await payments(weddingId)).toBe(0);
    });

    it('RN12 - a data de hoje também reabre', async () => {
      const { ana, weddingId } = await postEvent();

      const response = await patch(ana.cookie, weddingId, { eventDate: day(0) }).expect(200);

      expect(response.body.status).toBe('published');
      expect((await wedding(weddingId)).status).toBe('published');
    });

    it('RN12 - a data de ontem não reabre e não apaga o prazo', async () => {
      const { ana, weddingId } = await postEvent();

      const response = await patch(ana.cookie, weddingId, { eventDate: day(-1) }).expect(200);

      expect(response.body).toMatchObject({ status: 'post_event', rsvpDeadlineCleared: null });
      const row = await wedding(weddingId);
      expect(row.status).toBe('post_event');
      expect(row.rsvpDeadline).not.toBeNull();
      expect(await logs(weddingId, 'wedding.reopened')).toHaveLength(0);
    });

    it('RN12 - o prazo que ainda não venceu fica, e nada é devolvido', async () => {
      const { ana, weddingId } = await postEvent({
        rsvpDeadline: new Date(`${day(5)}T00:00:00Z`),
      });

      const response = await patch(ana.cookie, weddingId, { eventDate: day(20) }).expect(200);

      expect(response.body).toMatchObject({ status: 'published', rsvpDeadlineCleared: null });
      expect((await wedding(weddingId)).rsvpDeadline?.toISOString().slice(0, 10)).toBe(day(5));
    });

    it('RN12 - a rotina das 0h não devolve o casamento a post_event antes da hora', async () => {
      const { ana, weddingId } = await postEvent();
      await patch(ana.cookie, weddingId, { eventDate: day(0) }).expect(200);

      await worker.get(MoveToPostEvent).execute({ now: new Date() });

      expect((await wedding(weddingId)).status).toBe('published');
    });

    it('RN12 - published com data nova não gera log de reabertura', async () => {
      const { ana, weddingId } = await couple();

      const response = await patch(ana.cookie, weddingId, { eventDate: day(40) }).expect(200);

      expect(response.body).toMatchObject({ status: 'published', rsvpDeadlineCleared: null });
      expect(await logs(weddingId, 'wedding.reopened')).toHaveLength(0);
    });

    it('RN12 - em carência a data nova não muda o status', async () => {
      const { ana, weddingId } = await postEvent({
        status: 'grace',
        graceUntil: new Date(Date.now() + 10 * DAY_MS),
      });

      await patch(ana.cookie, weddingId, { eventDate: day(10) });

      expect((await wedding(weddingId)).status).toBe('grace');
      expect(await logs(weddingId, 'wedding.reopened')).toHaveLength(0);
    });

    it('RN12 - a data nova que esbarra na saída do ar segue recusada, sem reabrir', async () => {
      const { ana, weddingId } = await postEvent({ endDate: new Date(`${day(-1)}T00:00:00Z`) });

      const response = await patch(ana.cookie, weddingId, { eventDate: day(1) });

      expect(response.status).toBe(422);
      expect(response.body.error).toBe('END_DATE_OUT_OF_RANGE');
      const row = await wedding(weddingId);
      expect(row.status).toBe('post_event');
      expect(row.rsvpDeadline).not.toBeNull();
    });
  });
});
