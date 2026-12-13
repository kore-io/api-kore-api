import { localDate } from '@/shared/kernel/time/local-date';
import { getQueueToken } from '@nestjs/bullmq';
import type { TestingModule } from '@nestjs/testing';
import type { Job, Queue } from 'bullmq';
import { randomBytes, randomUUID } from 'node:crypto';
import { RsvpEmails } from '@/modules/notifications/application/rsvp-emails.use-cases';
import { NotificationsProcessor } from '@/modules/notifications/infrastructure/jobs/notifications.processor';
import {
  NOTIFICATIONS_QUEUE,
  NOTIFICATIONS_SWEEP_SCHEDULER_ID,
} from '@/modules/notifications/infrastructure/jobs/notifications-queue';
import {
  NOTIFICATION_EMAIL_STORE,
  type NotificationEmailStore,
} from '@/modules/notifications/application/ports/notification-email-store.port';
import { APPLICATION_LOG_WRITER } from '@/modules/logs/application/ports/application-log-writer.port';
import { AppConfigService } from '@/shared/config/app-config.service';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, waitForInbox } from '../support/harness/mailpit';
import { seedWedding } from '../support/factories/weddings';

const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? 'http://localhost:8025';
const MINUTE = 60_000;

/**
 * O relógio dos casos do Resumo diário: um dia fixo em São Paulo, e não a
 * hora de verdade. Antes o teste procurava um fuso "quieto" pela hora real e,
 * depois das 19h de São Paulo, caía num fuso fora do Brasil, que o banco
 * recusa (chk_weddings_timezone). As rotinas reais não rodam no e2e
 * (createTestWorker), então o `now` injetado é o único relógio.
 */
const TIMEZONE = 'America/Sao_Paulo';
const DAY = '2026-11-10';

/** O instante do DAY às hh:mm em São Paulo (UTC−3, sem horário de verão). */
function dayAt({ hour, minute }: { hour: number; minute: number }): Date {
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return new Date(`${DAY}T${hh}:${mm}:00-03:00`);
}

/** Os e-mails das respostas (E-mail e push RN01 a RN06 e RN09; worker e Mailpit). */
describe('E-mails das respostas (worker)', () => {
  let worker: TestingModule;
  let db: BackofficePrismaService;
  let emails: RsvpEmails;

  beforeAll(async () => {
    worker = await createTestWorker();
    db = worker.get(BackofficePrismaService);
    emails = worker.get(RsvpEmails);
  });

  afterAll(async () => {
    await worker?.close();
  });

  async function scenario({
    frequency,
    timezone = TIMEZONE,
  }: {
    frequency?: 'off' | 'immediate' | 'daily';
    timezone?: string;
  }) {
    const email = `ana.${randomUUID()}@kore.local`;
    const { id: userId } = await db.user.create({ data: { email, name: 'Ana Beatriz Moreira' } });
    const { weddingId } = await seedWedding({ db, ownerId: userId });
    await db.wedding.update({ where: { id: weddingId }, data: { timezone } });
    if (frequency)
      await db.notificationPreference.create({
        data: { userId, weddingId, type: 'rsvp', email: frequency },
      });
    const party = async (name: string) =>
      db.party.create({
        data: { weddingId, name, linkToken: randomBytes(16).toString('base64url') },
      });
    const moreira = await party('Família Moreira');
    const duarte = await party('Família Duarte');
    const entry = (partyId: string, name: string, at: Date, confirmed = 3, declined = 0) => ({
      partyId,
      name,
      confirmed,
      declined,
      at: at.toISOString(),
    });
    const notify = async (entries: ReturnType<typeof entry>[]) => {
      const updatedAt = new Date(Math.max(...entries.map((item) => Date.parse(item.at))));
      const existing = await db.notification.findFirst({
        where: { userId, weddingId, readAt: null },
      });
      if (existing)
        return db.notification.update({
          where: { id: existing.id },
          data: { payload: entries, count: entries.length, updatedAt },
        });
      return db.notification.create({
        data: {
          userId,
          weddingId,
          type: 'rsvp',
          groupKey: `rsvp:${weddingId}`,
          payload: entries,
          count: entries.length,
          updatedAt,
        },
      });
    };
    return { email, userId, weddingId, timezone, moreira, duarte, entry, notify };
  }
  const state = (userId: string, weddingId: string) =>
    db.notificationEmailState.findUnique({ where: { userId_weddingId: { userId, weddingId } } });
  const textOf = async (id: string) =>
    ((await (await fetch(`${MAILPIT_API_URL}/api/v1/message/${id}`)).json()) as { Text: string })
      .Text;

  it('RN04 - a rotina de 15 minutos fica agendada', async () => {
    const queue = worker.get<Queue>(getQueueToken(NOTIFICATIONS_QUEUE));
    const scheduler = await queue.getJobScheduler(NOTIFICATIONS_SWEEP_SCHEDULER_ID);
    expect(scheduler).toMatchObject({ pattern: '*/15 * * * *' });
    // No e2e, a rotina fica registrada, mas não dispara (createTestWorker).
    expect(scheduler?.next ?? 0).toBeGreaterThanOrEqual(Date.parse('2100-01-01T00:00:00Z'));
  });

  it('decisão 509(4) - com o e-mail marcado, a resposta espera; sem a marca, sai', async () => {
    const { email, userId, weddingId, moreira, entry, notify } = await scenario({
      frequency: 'immediate',
    });
    const now = new Date();
    await notify([entry(moreira.id, 'Família Moreira', new Date(now.getTime() - MINUTE))]);
    const send = () => emails.send({ userId, weddingId, mode: 'immediate', now });

    await db.user.update({
      where: { id: userId },
      data: { emailIssue: 'bounce', emailIssueAt: now },
    });
    expect(await send()).toEqual({ kind: 'skipped' });

    await db.user.update({
      where: { id: userId },
      data: { emailIssue: null, emailIssueAt: null },
    });
    expect(await send()).toEqual({ kind: 'sent' });
    expect(await waitForInbox({ to: email })).toHaveLength(1);
  });

  it('RN02 e RN03 - "Na hora": um e-mail com o que chegou; no intervalo de 15 minutos, espera; depois, só o que é novo', async () => {
    const { email, userId, weddingId, moreira, duarte, entry, notify } = await scenario({
      frequency: 'immediate',
    });
    const now = new Date();
    await notify([entry(moreira.id, 'Família Moreira', new Date(now.getTime() - MINUTE))]);
    await db.weddingStats.update({
      where: { weddingId },
      data: { confirmed: 96, declined: 18, pending: 28 },
    });

    expect(await emails.immediateAt({ userId, weddingId, now })).toEqual(now);
    expect(await emails.send({ userId, weddingId, mode: 'immediate', now })).toEqual({
      kind: 'sent',
    });
    const [first] = await waitForInbox({ to: email });
    expect(first.Subject).toBe('Família Moreira respondeu o convite');
    const text = await textOf(first.ID);
    expect(text).toContain('Olá, Ana.');
    expect(text).toContain('Família Moreira: 3 confirmados');
    expect(text).toContain(
      'No total, o casamento tem 96 confirmados, 18 recusados e 28 pendentes.',
    );
    expect(text).toContain('/app/configuracoes/notificacoes');
    expect(await state(userId, weddingId)).toMatchObject({ lastImmediateAt: now });

    // A Família Duarte responde 2 minutos depois: espera os 15 minutos do último.
    const later = new Date(now.getTime() + 2 * MINUTE);
    await notify([
      entry(moreira.id, 'Família Moreira', new Date(now.getTime() - MINUTE)),
      entry(duarte.id, 'Família Duarte', later, 2, 1),
    ]);
    expect(await emails.immediateAt({ userId, weddingId, now: later })).toEqual(
      new Date(now.getTime() + 15 * MINUTE),
    );
    expect(await emails.send({ userId, weddingId, mode: 'immediate', now: later })).toEqual({
      kind: 'later',
      at: new Date(now.getTime() + 15 * MINUTE),
    });

    const after = new Date(now.getTime() + 16 * MINUTE);
    await emails.send({ userId, weddingId, mode: 'immediate', now: after });
    const messages = await waitForInbox({ to: email, count: 2 });
    // Pelo assunto: dois e-mails no mesmo segundo vêm do Mailpit em qualquer ordem.
    expect(messages.map((message) => message.Subject).sort()).toEqual([
      'Família Duarte respondeu o convite',
      'Família Moreira respondeu o convite',
    ]);
    const second = messages.find((message) => message.Subject.startsWith('Família Duarte'));
    expect(await textOf(second!.ID)).not.toContain('Família Moreira');
  });

  it('RN03 - no máximo um e-mail a cada 15 minutos: os avisos no intervalo viram um só job, adiado, e um só e-mail', async () => {
    const { email, userId, weddingId, moreira, duarte, entry, notify } = await scenario({
      frequency: 'immediate',
    });
    const now = Date.now();
    // O último e-mail saiu há 5 minutos, com a Família Moreira.
    await notify([entry(moreira.id, 'Família Moreira', new Date(now - 6 * MINUTE))]);
    const lastImmediateAt = new Date(now - 5 * MINUTE);
    await db.notificationEmailState.create({
      data: {
        userId,
        weddingId,
        emailedThrough: new Date(now - 6 * MINUTE),
        lastImmediateAt,
      },
    });
    const processor = worker.get(NotificationsProcessor);
    const queue = worker.get<Queue>(getQueueToken(NOTIFICATIONS_QUEUE));
    const notified = () =>
      processor.process({ name: 'notified', data: { weddingId, userIds: [userId] } } as Job);

    // A Família Duarte responde; 5 minutos depois, mais um grupo.
    await notify([
      entry(moreira.id, 'Família Moreira', new Date(now - 6 * MINUTE)),
      entry(duarte.id, 'Família Duarte', new Date(now - MINUTE)),
    ]);
    await notified();
    const carla = await db.party.create({
      data: {
        weddingId,
        name: 'Carla e Rafael',
        linkToken: randomBytes(16).toString('base64url'),
      },
    });
    await notify([
      entry(moreira.id, 'Família Moreira', new Date(now - 6 * MINUTE)),
      entry(duarte.id, 'Família Duarte', new Date(now - MINUTE)),
      entry(carla.id, 'Carla e Rafael', new Date(now)),
    ]);
    await notified();

    const jobs = (await queue.getDelayed()).filter(
      (job) => job.name === 'email' && (job.data as { userId: string }).userId === userId,
    );
    try {
      expect(jobs).toHaveLength(1);
      // Adiado para 15 minutos depois do último e-mail.
      const runAt = jobs[0].timestamp + (jobs[0].opts.delay ?? 0);
      expect(Math.abs(runAt - (lastImmediateAt.getTime() + 15 * MINUTE))).toBeLessThan(5_000);

      // Ao rodar, um só e-mail com os dois grupos novos.
      expect(
        await emails.send({
          userId,
          weddingId,
          mode: 'immediate',
          now: new Date(lastImmediateAt.getTime() + 15 * MINUTE + 1_000),
        }),
      ).toEqual({ kind: 'sent' });
      const sent = await waitForInbox({ to: email });
      expect(sent.map((message) => message.Subject)).toEqual(['2 grupos responderam o convite']);
    } finally {
      await Promise.all(jobs.map((job) => job.remove()));
    }
  });

  it('RN04 - o Resumo diário: antes das 20h no fuso, nada; depois, um só no dia, mesmo rodando de novo', async () => {
    const { email, userId, weddingId, moreira, duarte, entry, notify } = await scenario({});
    const at = dayAt({ hour: 12, minute: 0 });
    await notify([
      entry(moreira.id, 'Família Moreira', at),
      entry(duarte.id, 'Família Duarte', new Date(at.getTime() + MINUTE), 2, 1),
    ]);

    const before = dayAt({ hour: 19, minute: 59 });
    expect(await emails.send({ userId, weddingId, mode: 'digest', now: before })).toEqual({
      kind: 'skipped',
    });
    const evening = dayAt({ hour: 20, minute: 10 });
    expect(await emails.send({ userId, weddingId, mode: 'digest', now: evening })).toEqual({
      kind: 'sent',
    });
    const [digest] = await waitForInbox({ to: email });
    expect(digest.Subject).toBe('Resumo do dia: 2 grupos responderam');
    expect(await textOf(digest.ID)).toContain('Hoje, 2 grupos responderam o convite:');

    await notify([
      entry(moreira.id, 'Família Moreira', at),
      entry(duarte.id, 'Família Duarte', new Date(at.getTime() + MINUTE), 2, 1),
      entry(moreira.id, 'Família Moreira', new Date(evening.getTime() + MINUTE), 4, 0),
    ]);
    expect(
      await emails.send({
        userId,
        weddingId,
        mode: 'digest',
        now: new Date(evening.getTime() + 15 * MINUTE),
      }),
    ).toEqual({ kind: 'skipped' });
    expect(await inbox({ to: email })).toHaveLength(1);
  });

  it('RN04 (decisão 246) - sem novidade, sem resumo: o dia fica fechado, e a resposta das 22h vai no resumo de amanhã', async () => {
    const { email, userId, weddingId, timezone, moreira, entry, notify } = await scenario({});
    await db.wedding.update({
      where: { id: weddingId },
      data: { status: 'published', publishedAt: new Date() },
    });
    const evening = dayAt({ hour: 20, minute: 10 });

    await emails.sweep({ now: evening, weddingId });

    expect(await inbox({ to: email })).toHaveLength(0);
    expect((await state(userId, weddingId))?.lastDigestDate?.toISOString().slice(0, 10)).toBe(
      localDate({ at: evening, timezone }),
    );

    const late = dayAt({ hour: 22, minute: 0 });
    await notify([entry(moreira.id, 'Família Moreira', late)]);
    await emails.sweep({ now: new Date(late.getTime() + 15 * MINUTE), weddingId });
    expect(await inbox({ to: email })).toHaveLength(0);

    await emails.sweep({ now: new Date(evening.getTime() + 24 * 60 * MINUTE), weddingId });
    const [digest] = await waitForInbox({ to: email });
    expect(digest.Subject).toBe('Resumo do dia: 1 grupo respondeu');
  });

  it('RN05 e RN09 - e-mail desligado e quem perdeu o vínculo não recebem', async () => {
    const off = await scenario({ frequency: 'off' });
    await off.notify([off.entry(off.moreira.id, 'Família Moreira', new Date())]);
    expect(
      await emails.send({
        userId: off.userId,
        weddingId: off.weddingId,
        mode: 'immediate',
        now: new Date(),
      }),
    ).toEqual({ kind: 'skipped' });

    const removed = await scenario({ frequency: 'immediate' });
    await removed.notify([removed.entry(removed.moreira.id, 'Família Moreira', new Date())]);
    await db.membership.updateMany({
      where: { weddingId: removed.weddingId },
      data: { removedAt: new Date() },
    });
    expect(
      await emails.send({
        userId: removed.userId,
        weddingId: removed.weddingId,
        mode: 'immediate',
        now: new Date(),
      }),
    ).toEqual({ kind: 'skipped' });
    expect(await inbox({ to: off.email })).toHaveLength(0);
    expect(await inbox({ to: removed.email })).toHaveLength(0);
  });

  it('Casamento bloqueado RN06 - com o bloqueio, nem o "Na hora" nem o Resumo saem e o casamento sai da rotina; no desbloqueio, o que esperava sai', async () => {
    const immediate = await scenario({ frequency: 'immediate' });
    const daily = await scenario({ frequency: 'daily' });
    const store = worker.get<NotificationEmailStore>(NOTIFICATION_EMAIL_STORE);
    for (const item of [immediate, daily]) {
      await item.notify([item.entry(item.moreira.id, 'Família Moreira', new Date())]);
      await db.wedding.update({ where: { id: item.weddingId }, data: { blockedAt: new Date() } });
      expect(await store.candidates({ weddingId: item.weddingId })).toEqual([]);
    }
    const now = new Date();
    expect(
      await emails.send({
        userId: immediate.userId,
        weddingId: immediate.weddingId,
        mode: 'immediate',
        now,
      }),
    ).toEqual({ kind: 'skipped' });
    expect(
      await emails.send({
        userId: daily.userId,
        weddingId: daily.weddingId,
        mode: 'digest',
        now: dayAt({ hour: 21, minute: 0 }),
      }),
    ).toEqual({ kind: 'skipped' });
    expect(await state(immediate.userId, immediate.weddingId)).toMatchObject({
      emailedThrough: null,
    });
    expect(await inbox({ to: immediate.email })).toHaveLength(0);
    expect(await inbox({ to: daily.email })).toHaveLength(0);

    // Desbloqueado (RN08): volta à rotina, e o que esperava sai.
    await db.wedding.update({ where: { id: immediate.weddingId }, data: { blockedAt: null } });
    expect(await store.candidates({ weddingId: immediate.weddingId })).toEqual([
      { userId: immediate.userId, weddingId: immediate.weddingId },
    ]);
    expect(
      await emails.send({
        userId: immediate.userId,
        weddingId: immediate.weddingId,
        mode: 'immediate',
        now: new Date(),
      }),
    ).toEqual({ kind: 'sent' });
    await waitForInbox({ to: immediate.email, subject: 'Família Moreira respondeu o convite' });
  });

  it('Casamento bloqueado RN06 - o Resumo do bloqueado não fecha o dia: desbloqueado às 21h, ele sai no mesmo dia', async () => {
    const daily = await scenario({ frequency: 'daily' });
    await daily.notify([
      daily.entry(daily.moreira.id, 'Família Moreira', dayAt({ hour: 14, minute: 0 })),
    ]);
    await db.wedding.update({
      where: { id: daily.weddingId },
      data: { status: 'published', blockedAt: new Date() },
    });
    const store = worker.get<NotificationEmailStore>(NOTIFICATION_EMAIL_STORE);
    await store.closeQuietDigests({
      now: dayAt({ hour: 20, minute: 15 }),
      skip: [],
      weddingId: daily.weddingId,
    });
    expect((await state(daily.userId, daily.weddingId))?.lastDigestDate ?? null).toBeNull();

    await db.wedding.update({ where: { id: daily.weddingId }, data: { blockedAt: null } });
    expect(
      await emails.send({
        userId: daily.userId,
        weddingId: daily.weddingId,
        mode: 'digest',
        now: dayAt({ hour: 21, minute: 0 }),
      }),
    ).toEqual({ kind: 'sent' });
  });

  it('RN06 - o envio recusado não avança o cursor e grava notification.email_failed; o próximo leva o que faltou', async () => {
    const { userId, weddingId, moreira, entry, notify } = await scenario({});
    await notify([entry(moreira.id, 'Família Moreira', new Date(Date.now() - 20 * MINUTE))]);
    // O sweep recortado ao casamento deste teste: o kore_test é compartilhado e
    // cresce, e varrer todos os candidatos estourava o tempo do caso.
    const store = worker.get<NotificationEmailStore>(NOTIFICATION_EMAIL_STORE);
    // A consulta real dos candidatos traz o par deste teste (o recorte não a esconde).
    expect(await store.candidates()).toContainEqual({ userId, weddingId });
    const scoped: NotificationEmailStore = Object.assign(
      Object.create(store) as NotificationEmailStore,
      {
        candidates: () => Promise.resolve([{ userId, weddingId }]),
      },
    );
    const failing = new RsvpEmails(
      scoped,
      { send: () => Promise.reject(new Error('SMTP fora')), ping: () => Promise.resolve() },
      worker.get(APPLICATION_LOG_WRITER),
      worker.get(AppConfigService),
    );
    await db.notificationPreference.create({
      data: { userId, weddingId, type: 'rsvp', email: 'immediate' },
    });

    const result = await failing.sweep({ now: new Date(), weddingId });

    expect(result.failed).toBeGreaterThanOrEqual(1);
    expect((await state(userId, weddingId))?.emailedThrough ?? null).toBeNull();
    expect(
      await db.applicationLog.count({
        where: { weddingId, action: 'notification.email_failed', entityId: userId },
      }),
    ).toBeGreaterThanOrEqual(1);
    // A rede de segurança manda o "Na hora" que esperou mais de 15 minutos.
    expect(await emails.send({ userId, weddingId, mode: 'catch_up', now: new Date() })).toEqual({
      kind: 'sent',
    });
  });

  it('RN03 - o aviso da API vira um e-mail "Na hora" pela fila', async () => {
    const { email, userId, weddingId, moreira, entry, notify } = await scenario({
      frequency: 'immediate',
    });
    await notify([entry(moreira.id, 'Família Moreira', new Date())]);
    const queue = worker.get<Queue>(getQueueToken(NOTIFICATIONS_QUEUE));

    await queue.add('notified', { weddingId, userIds: [userId] });

    const [message] = await waitForInbox({ to: email });
    expect(message.Subject).toBe('Família Moreira respondeu o convite');
  });
});
