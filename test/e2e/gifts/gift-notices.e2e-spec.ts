import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { GIFT_CLOCK } from '@/modules/gifts/application/ports/gift-clock.port';
import { TRASH_PURGE, type TrashPurge } from '@/modules/guests/application/ports/trash-purge.port';
import { NOTIFICATION_DISPATCHER } from '@/modules/notifications/application/ports/notification-dispatcher.port';
import { PUSH_STORE } from '@/modules/notifications/application/ports/push-store.port';
import type { PushTarget } from '@/modules/notifications/application/ports/push-sender.port';
import { RsvpEmails } from '@/modules/notifications/application/rsvp-emails.use-cases';
import { RsvpPush } from '@/modules/notifications/application/rsvp-push.use-case';
import { AppConfigService } from '@/shared/config/app-config.service';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { inbox, waitForInbox } from '../support/harness/mailpit';
import { staffUser } from '../support/harness/sessions';
import { giftSite } from '../support/factories/gift-sites';

const APP_ORIGIN = 'http://localhost:5173';
const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? 'http://localhost:8025';
const MINUTE = 60_000;
const DAY = '2026-11-10';
/** O instante do DAY às hh:mm em São Paulo (UTC−3). */
const dayAt = (hour: number, minute = 0) =>
  new Date(`${DAY}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-03:00`);

/** O dia seguinte ao DAY, às 10h mais `minute` minutos. */
const nextDay = (minute: number) =>
  new Date(dayAt(10).getTime() + 24 * 3_600_000 + minute * 60_000);

type Entry = {
  declaredGiftId: string;
  partyId: string;
  name: string | null;
  amountCents: number;
  giftTitle: string;
  at: string;
};

/**
 * Os avisos dos presentes informados: a central, o e-mail e o push (Presentes
 * informados RN05, RN10, RN11 e RN13; decisões 375, D12, 379 e 380).
 */
describe('Avisos dos presentes informados (banco real)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let db: BackofficePrismaService;
  let emails: RsvpEmails;
  let now = dayAt(10);
  const dispatched: { weddingId: string; userIds: readonly string[]; type?: string }[] = [];

  beforeAll(async () => {
    app = await createTestApp({
      override: (builder) =>
        builder
          .overrideProvider(GIFT_CLOCK)
          .useValue({ now: () => now })
          // O aviso ao worker fica aqui: os envios são chamados com a hora do teste.
          .overrideProvider(NOTIFICATION_DISPATCHER)
          .useValue({
            notified: (call: (typeof dispatched)[number]) => {
              dispatched.push(call);
              return Promise.resolve();
            },
          }),
    });
    worker = await createTestWorker();
    db = app.get(BackofficePrismaService);
    emails = worker.get(RsvpEmails);
  });

  beforeEach(() => {
    now = dayAt(10);
    dispatched.length = 0;
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const scenario = async () => {
    const site = await giftSite({ app, db, at: dayAt(8) });
    const rocha = await site.party('Família Rocha', 'Bruno Lima');
    const silva = await site.party('Família Silva', 'Joana Silva');
    const emailOf = async (userId: string) =>
      (await db.user.findUniqueOrThrow({ where: { id: userId } })).email!;
    return { ...site, rocha, silva, email: await emailOf(site.ana.userId), emailOf };
  };
  type Scenario = Awaited<ReturnType<typeof scenario>>;

  const declare = async (party: Scenario['rocha'], at: Date, body: object = {}) => {
    now = at;
    return (await party.declare(body).expect(201)).body.id as string;
  };
  const notices = (userId: string, weddingId: string) =>
    db.notification.findMany({
      where: { userId, weddingId, type: 'gift' },
      orderBy: { createdAt: 'asc' },
    });
  const entriesOf = (payload: unknown) => (payload as Entry[]).map((entry) => entry.declaredGiftId);
  const preference = (userId: string, weddingId: string, type: 'rsvp' | 'gift', data: object) =>
    db.notificationPreference.create({ data: { userId, weddingId, type, ...data } });
  const state = (userId: string, weddingId: string) =>
    db.notificationEmailState.findUnique({ where: { userId_weddingId: { userId, weddingId } } });
  const textOf = async (id: string) =>
    ((await (await fetch(`${MAILPIT_API_URL}/api/v1/message/${id}`)).json()) as { Text: string })
      .Text;
  const bySubject = async (to: string, subject: string) => {
    const [message] = await waitForInbox({ to, subject });
    return textOf(message.ID);
  };
  const send = (
    { weddingId }: { weddingId: string },
    userId: string,
    mode: 'immediate' | 'catch_up' | 'digest',
    at: Date,
  ) => emails.send({ userId, weddingId, mode, type: 'gift', now: at });

  it('RN10 - cada pessoa dona recebe a entrada por aviso, somando na não lida; depois de lida, abre outra; a colaboradora não recebe', async () => {
    const s = await scenario();
    const { weddingId, ana, marcos, juliana, rocha, silva } = s;
    const key = randomUUID();

    const first = await declare(rocha, dayAt(10), { key });
    const second = await declare(silva, dayAt(10, 5), { amountCents: 20_000 });
    await rocha.declare({ key }).expect(201);

    for (const owner of [ana, marcos]) {
      const [notice, ...others] = await notices(owner.userId, weddingId);
      expect(others).toEqual([]);
      expect(notice).toMatchObject({
        count: 2,
        groupKey: `gift:${weddingId}`,
        readAt: null,
        updatedAt: dayAt(10, 5),
      });
      expect(notice.payload).toEqual([
        {
          declaredGiftId: first,
          partyId: rocha.id,
          name: 'Família Rocha',
          amountCents: 50_000,
          giftTitle: 'Lua de mel',
          at: dayAt(10).toISOString(),
        },
        expect.objectContaining({ declaredGiftId: second, name: 'Família Silva' }),
      ]);
    }
    expect(await notices(juliana.userId, weddingId)).toEqual([]);
    // A repetição do mesmo envio não avisa de novo.
    expect(dispatched).toEqual([
      { weddingId, userIds: expect.any(Array), type: 'gift' },
      { weddingId, userIds: expect.any(Array), type: 'gift' },
    ]);
    expect([...dispatched[0].userIds].sort()).toEqual([ana.userId, marcos.userId].sort());

    await db.notification.updateMany({
      where: { userId: ana.userId, weddingId },
      data: { readAt: dayAt(10, 6) },
    });
    const third = await declare(rocha, dayAt(10, 7));
    expect((await notices(ana.userId, weddingId)).map((row) => entriesOf(row.payload))).toEqual([
      [first, second],
      [third],
    ]);
  });

  it('RN10 - a central e as preferências do tipo gift são só das pessoas donas', async () => {
    const s = await scenario();
    const { weddingId, ana, juliana, rocha } = s;
    await declare(rocha, dayAt(10));
    const center = (cookie: string) =>
      http()
        .get('/v1/me/notifications')
        .query({ weddingId, type: 'gift' })
        .set('Cookie', cookie)
        .expect(200);
    const preferences = async (cookie: string) =>
      (
        (
          await http()
            .get('/v1/me/notification-preferences')
            .query({ weddingId })
            .set('Cookie', cookie)
            .expect(200)
        ).body.items as { type: string }[]
      ).map((item) => item.type);
    const put = (cookie: string, body: object) =>
      http()
        .put('/v1/me/notification-preferences')
        .set('Cookie', cookie)
        .set('Origin', APP_ORIGIN)
        .send(body);

    const mine = await center(ana.cookie);
    expect(mine.body.items).toEqual([
      expect.objectContaining({
        type: 'gift',
        count: 1,
        partnerNames: ['Ana', 'Marcos'],
        payload: [expect.objectContaining({ name: 'Família Rocha', amountCents: 50_000 })],
      }),
    ]);
    expect((await center(juliana.cookie)).body.items).toEqual([]);
    expect(await preferences(ana.cookie)).toEqual(['rsvp', 'gift', 'billing']);
    expect(await preferences(juliana.cookie)).toEqual(['rsvp']);
    await put(ana.cookie, { weddingId, type: 'gift', email: 'immediate' }).expect(200);
    const refused = await put(juliana.cookie, { weddingId, type: 'gift', email: 'off' }).expect(
      403,
    );
    expect(refused.body.error).toBe('ACTION_NOT_ALLOWED');
    // Sem casamento, a preferência é a da cerimonialista, que não tem o tipo.
    await put(ana.cookie, { type: 'gift', email: 'off' }).expect(400);
    // No Ver como o casal, o suporte não alcança a central de ninguém.
    const support = await staffUser({ app, role: 'support' });
    await http()
      .get('/v1/me/notifications')
      .query({ weddingId })
      .set('Cookie', support.cookie)
      .expect(404);
  });

  it('RN05 e RN10 - o Desfazer tira aquele aviso, também da notificação lida, apaga a que fica vazia e não muda a ordem', async () => {
    const s = await scenario();
    const { weddingId, ana, marcos, rocha, silva } = s;
    const first = await declare(rocha, dayAt(10));
    const second = await declare(silva, dayAt(10, 1));
    await db.notification.updateMany({
      where: { userId: ana.userId, weddingId },
      data: { readAt: dayAt(10, 2) },
    });
    const third = await declare(rocha, dayAt(10, 3));

    await rocha.withdraw(first).expect(204);
    await rocha.withdraw(third).expect(204);

    const [read, ...rest] = await notices(ana.userId, weddingId);
    expect(rest).toEqual([]);
    expect(read).toMatchObject({ count: 1, updatedAt: dayAt(10, 1), readAt: dayAt(10, 2) });
    expect(entriesOf(read.payload)).toEqual([second]);
    // Marcos não leu: uma só, com o que sobrou.
    expect((await notices(marcos.userId, weddingId)).map((row) => entriesOf(row.payload))).toEqual([
      [second],
    ]);
  });

  it('decisão 409(1) - o Resumo diário com mais de 50 presentes lista os 50 mais novos e termina com "e mais {n} presentes."; com 51, "e mais 1 presente."; com até 50, sem a linha', async () => {
    const s = await scenario();
    const { weddingId } = s;
    const parties = [
      s.rocha,
      s.silva,
      ...(await Promise.all([1, 2, 3, 4].map((n) => s.party(`Família ${n}`, `Convidado ${n}`)))),
    ];
    for (let n = 0; n < 54; n++) await declare(parties[n % 6], dayAt(10, n));

    await emails.sweep({ now: dayAt(20), weddingId });
    const text = await bySubject(s.email, 'Resumo do dia: 54 presentes informados');

    // O assunto e a abertura levam o total do dia; a lista, os 50 mais novos.
    expect(text).toContain('Hoje, 54 presentes foram informados:');
    expect(text.match(/informou um presente de/g)).toHaveLength(50);
    expect(text).toContain('e mais 4 presentes.');
    expect(text.indexOf('e mais 4 presentes.')).toBeGreaterThan(
      text.lastIndexOf('informou um presente'),
    );
    expect(text.indexOf('e mais 4 presentes.')).toBeLessThan(text.indexOf('Confira cada valor'));
  });

  it('decisão 409(1) - o Resumo com 51 avisos diz "e mais 1 presente."; com 50, sem a linha; o aviso desfeito antes do envio não conta como "mais"', async () => {
    const run = async ({ total, withdrawn }: { total: number; withdrawn?: number }) => {
      const s = await scenario();
      const six = [
        s.rocha,
        s.silva,
        ...(await Promise.all([1, 2, 3, 4].map((n) => s.party(`Família ${n}`, `Convidado ${n}`)))),
      ];
      const ids: string[] = [];
      for (let n = 0; n < total; n++) ids.push(await declare(six[n % 6], dayAt(10, n)));
      if (withdrawn !== undefined) await six[withdrawn % 6].withdraw(ids[withdrawn]).expect(204);
      await emails.sweep({ now: dayAt(20), weddingId: s.weddingId });
      return s.email;
    };

    const many = await bySubject(
      await run({ total: 51 }),
      'Resumo do dia: 51 presentes informados',
    );
    expect(many).toContain('e mais 1 presente.');
    const exact = await bySubject(
      await run({ total: 50 }),
      'Resumo do dia: 50 presentes informados',
    );
    expect(exact).not.toContain('e mais');
    // 51 avisos e um desfeito: 50 ativos, 49 no payload; o que falta é 1 (o mais antigo, ativo).
    const withdrawn = await bySubject(
      await run({ total: 51, withdrawn: 47 }),
      'Resumo do dia: 50 presentes informados',
    );
    expect(withdrawn).toContain('e mais 1 presente.');
  });

  it('decisão 409(1) - o "e mais {n}" só conta o que veio depois do último e-mail: a não lida soma vários dias, e o que o Resumo de ontem já levou não volta', async () => {
    const s = await scenario();
    const parties = [
      s.rocha,
      s.silva,
      ...(await Promise.all([1, 2, 3, 4].map((n) => s.party(`Família ${n}`, `Convidado ${n}`)))),
    ];
    for (let n = 0; n < 30; n++) await declare(parties[n % 6], dayAt(10, n));
    await emails.sweep({ now: dayAt(20), weddingId: s.weddingId });
    await bySubject(s.email, 'Resumo do dia: 30 presentes informados');

    // Dia seguinte, sem abrir a central: 25 novos na mesma não lida (55 no total).
    for (let n = 0; n < 25; n++) await declare(parties[n % 6], nextDay(n));
    await emails.sweep({
      now: new Date(dayAt(20).getTime() + 24 * 3_600_000),
      weddingId: s.weddingId,
    });
    const second = await bySubject(s.email, 'Resumo do dia: 25 presentes informados');
    expect(second).toContain('Hoje, 25 presentes foram informados:');
    expect(second.match(/informou um presente de/g)).toHaveLength(25);
    expect(second).not.toContain('e mais');
  });

  it('decisão 409(1) - o "e mais {n}" é só da janela da própria pessoa: a dona que chega depois não conta os presentes de antes de ser dona', async () => {
    const s = await scenario();
    const { weddingId, marcos } = s;
    const parties = [s.rocha, s.silva];
    // Marcos é colaborador quando os 5 primeiros chegam (sem aviso para ele).
    await db.membership.updateMany({
      where: { userId: marcos.userId, weddingId },
      data: { role: 'collaborator' },
    });
    for (let n = 0; n < 5; n++) await declare(parties[n % 2], dayAt(9, n));
    await db.membership.updateMany({
      where: { userId: marcos.userId, weddingId },
      data: { role: 'owner' },
    });
    for (let n = 0; n < 2; n++) await declare(parties[n % 2], dayAt(10, n));

    await emails.sweep({ now: dayAt(20), weddingId });
    const text = await bySubject(
      await s.emailOf(marcos.userId),
      'Resumo do dia: 2 presentes informados',
    );
    expect(text).toContain('Hoje, 2 presentes foram informados:');
    expect(text).not.toContain('e mais');
  });

  it('decisão 409(1) - a não lida guarda as 50 entradas mais novas, com o total em count; o Desfazer e o pedido do titular acertam a conta, também do aviso que já saiu', async () => {
    const s = await scenario();
    const { weddingId, ana, marcos, silva } = s;
    const parties = [
      s.rocha,
      silva,
      ...(await Promise.all([1, 2, 3, 4].map((n) => s.party(`Família ${n}`, `Convidado ${n}`)))),
    ];
    const ids: string[] = [];
    for (let n = 0; n < 54; n++) ids.push(await declare(parties[n % 6], dayAt(10, n)));
    const notice = async (userId: string) => {
      const [row, ...others] = await notices(userId, weddingId);
      expect(others).toEqual([]);
      return { count: row.count, entries: entriesOf(row.payload) };
    };

    for (const owner of [ana, marcos])
      expect(await notice(owner.userId)).toEqual({ count: 54, entries: ids.slice(4) });

    // O mais antigo já saiu do payload: o total cai, a lista não muda.
    await parties[0].withdraw(ids[0]).expect(204);
    expect(await notice(ana.userId)).toEqual({ count: 53, entries: ids.slice(4) });
    // Um que está no payload sai das duas coisas.
    await parties[5].withdraw(ids[53]).expect(204);
    expect(await notice(ana.userId)).toEqual({ count: 52, entries: ids.slice(4, 53) });

    // O grupo de uma pessoa só: os 8 avisos que restam (o do teto já saiu antes) vão juntos.
    const support = await staffUser({ app, role: 'support' });
    await http()
      .post(`/v1/admin/weddings/${weddingId}/guests/${parties[0].guestId}/erase`)
      .set('Cookie', support.cookie)
      .set('Origin', APP_ORIGIN)
      .send({ requestChannel: 'email' })
      .expect(200);
    const mine = ids.filter((_, index) => index % 6 === 0 && index > 0);
    expect(await notice(ana.userId)).toEqual({
      count: 52 - mine.length,
      entries: ids.slice(4, 53).filter((id) => !mine.includes(id)),
    });
    expect((await notice(marcos.userId)).count).toBe(52 - mine.length);

    // O pedido do titular de um grupo com um aviso ATIVO que o teto já tirou do
    // payload (o do 1º ao 4º): a conta o desconta, porque a central é tirada antes
    // de o aviso ser apagado.
    const before = await notice(ana.userId);
    const second = ids.filter((_, index) => index % 6 === 1);
    expect(ids.indexOf(second[0])).toBeLessThan(4);
    await http()
      .post(`/v1/admin/weddings/${weddingId}/guests/${parties[1].guestId}/erase`)
      .set('Cookie', support.cookie)
      .set('Origin', APP_ORIGIN)
      .send({ requestChannel: 'email' })
      .expect(200);
    const inPayload = second.filter((id) => before.entries.includes(id));
    expect(inPayload).toHaveLength(second.length - 1);
    expect(await notice(ana.userId)).toEqual({
      count: before.count - second.length,
      entries: before.entries.filter((id) => !second.includes(id)),
    });
  });

  it('RN13 - o pedido do titular tira os avisos dele da central; o grupo expurgado fica sem o nome', async () => {
    const s = await scenario();
    const { weddingId, ana, rocha, silva } = s;
    await declare(rocha, dayAt(10));
    const kept = await declare(silva, dayAt(10, 1));
    const support = await staffUser({ app, role: 'support' });

    await http()
      .post(`/v1/admin/weddings/${weddingId}/guests/${rocha.guestId}/erase`)
      .set('Cookie', support.cookie)
      .set('Origin', APP_ORIGIN)
      .send({ requestChannel: 'email' })
      .expect(200);
    const [after] = await notices(ana.userId, weddingId);
    expect(after.count).toBe(1);
    expect(entriesOf(after.payload)).toEqual([kept]);
    expect(JSON.stringify(after.payload)).not.toContain('Família Rocha');

    await db.party.update({
      where: { id: silva.id },
      data: { deletedAt: new Date(dayAt(10).getTime() - 40 * 24 * 60 * MINUTE) },
    });
    await worker.get<TrashPurge>(TRASH_PURGE).purgeDue({ now: dayAt(11) });

    const [purged] = await notices(ana.userId, weddingId);
    expect(purged.payload).toEqual([
      expect.objectContaining({ declaredGiftId: kept, name: null, amountCents: 50_000 }),
    ]);
  });

  it('RN11 - "Na hora": o grupo e o valor, sem a mensagem nem valor no assunto, só os que ainda valem, com a janela de 15 minutos própria', async () => {
    const s = await scenario();
    const { weddingId, ana, rocha, silva, email } = s;
    await preference(ana.userId, weddingId, 'gift', { email: 'immediate' });
    await declare(rocha, dayAt(10), { message: 'Segredo da mensagem' });

    expect(
      await emails.immediateAt({ userId: ana.userId, weddingId, type: 'gift', now: dayAt(10) }),
    ).toEqual(dayAt(10));
    expect(await send(s, ana.userId, 'immediate', dayAt(10))).toEqual({ kind: 'sent' });

    const one = await bySubject(email, 'Família Rocha informou um presente');
    expect(one).toContain('Olá, Ana.');
    expect(one).toMatch(
      /Família Rocha informou um presente de R\$\s500 — confira no seu extrato\./,
    );
    expect(one).toContain('/app/presentes/informados');
    expect(one).toContain('/app/configuracoes/notificacoes');
    expect(one).not.toContain('Segredo');
    expect(await state(ana.userId, weddingId)).toMatchObject({
      giftEmailedThrough: dayAt(10),
      giftLastImmediateAt: dayAt(10),
      emailedThrough: null,
      lastImmediateAt: null,
    });

    // Dentro da janela, espera; depois, só o que é novo e ainda vale.
    await declare(silva, dayAt(10, 2), { amountCents: 20_000 });
    const hidden = await declare(rocha, dayAt(10, 3), { amountCents: 30_000 });
    const withdrawn = await declare(silva, dayAt(10, 4), { amountCents: 40_000 });
    await declare(rocha, dayAt(10, 5), { amountCents: 150_050 });
    await db.declaredGift.update({ where: { id: hidden }, data: { hiddenAt: dayAt(10, 6) } });
    await silva.withdraw(withdrawn).expect(204);
    expect(await send(s, ana.userId, 'immediate', dayAt(10, 6))).toEqual({
      kind: 'later',
      at: dayAt(10, 15),
    });
    await send(s, ana.userId, 'immediate', dayAt(10, 15));

    const many = await bySubject(email, '2 presentes informados');
    expect(many).toContain('Novos presentes foram informados:');
    expect(many).toMatch(/Família Silva informou um presente de R\$\s200/);
    expect(many).toMatch(/Família Rocha informou um presente de R\$\s1\.500,50/);
    expect(many).toContain('Confira cada valor no seu extrato.');
    expect(many).not.toMatch(/R\$\s(300|400|500)\b/);
    expect((await state(ana.userId, weddingId))?.giftEmailedThrough).toEqual(dayAt(10, 5));
    expect(await send(s, ana.userId, 'immediate', dayAt(11))).toEqual({ kind: 'skipped' });
    expect(await inbox({ to: email })).toHaveLength(2);
  });

  it('RN11 - a rotina de 15 minutos manda o "Na hora" que se perdeu', async () => {
    const s = await scenario();
    const { weddingId, ana, rocha, email } = s;
    await preference(ana.userId, weddingId, 'gift', { email: 'immediate' });
    await declare(rocha, dayAt(10));

    await emails.sweep({ now: dayAt(10, 10), weddingId });
    expect(await inbox({ to: email })).toEqual([]);
    await emails.sweep({ now: dayAt(10, 16), weddingId });

    await waitForInbox({ to: email, subject: 'Família Rocha informou um presente' });
  });

  it('RN11 - o resumo diário é um só: só presentes, ou as respostas e os presentes, sem os desfeitos e os ocultos', async () => {
    const s = await scenario();
    const { weddingId, ana, marcos, juliana, rocha, silva, email, emailOf } = s;
    // Marcos não quer as respostas: o resumo dele leva só os presentes.
    await preference(marcos.userId, weddingId, 'rsvp', { email: 'off' });
    await declare(rocha, dayAt(10), { message: 'Segredo da mensagem' });
    const hidden = await declare(silva, dayAt(11), { amountCents: 20_000 });
    const withdrawn = await declare(silva, dayAt(12), { amountCents: 30_000 });
    await db.declaredGift.update({ where: { id: hidden }, data: { hiddenAt: dayAt(13) } });
    await silva.withdraw(withdrawn).expect(204);
    await db.notification.create({
      data: {
        userId: ana.userId,
        weddingId,
        type: 'rsvp',
        groupKey: `rsvp:${randomBytes(8).toString('hex')}`,
        count: 1,
        payload: [
          {
            partyId: silva.id,
            name: 'Família Silva',
            confirmed: 1,
            declined: 0,
            at: dayAt(12).toISOString(),
          },
        ],
        updatedAt: dayAt(12),
      },
    });

    await emails.sweep({ now: dayAt(19, 59), weddingId });
    expect(await inbox({ to: email })).toEqual([]);
    await emails.sweep({ now: dayAt(20), weddingId });
    await emails.sweep({ now: dayAt(20, 15), weddingId });

    const both = await bySubject(email, 'Resumo do dia: respostas e presentes');
    expect(both).toContain('Hoje, 1 grupo respondeu o convite:');
    expect(both).toContain('Família Silva: 1 confirmado');
    expect(both).toContain('Presentes informados hoje:');
    expect(both).toMatch(/Família Rocha informou um presente de R\$\s500/);
    expect(both).toContain('Ver a lista de convidados: ');
    expect(both).toContain('Ver presentes informados: ');
    expect(both).not.toMatch(/R\$\s(200|300)\b/);
    expect(both).not.toContain('Segredo');
    const giftsOnly = await bySubject(
      await emailOf(marcos.userId),
      'Resumo do dia: 1 presente informado',
    );
    expect(giftsOnly).toContain('Hoje, 1 presente foi informado:');
    expect(giftsOnly).not.toContain('respondeu o convite');
    expect(await inbox({ to: email })).toHaveLength(1);
    expect(await inbox({ to: await emailOf(juliana.userId) })).toEqual([]);
    expect(await state(ana.userId, weddingId)).toMatchObject({
      emailedThrough: dayAt(12),
      giftEmailedThrough: dayAt(11),
    });
  });

  it('RN10 e RN11 - quem é só colaboradora não recebe o e-mail dos presentes, mesmo com a preferência e o aviso de quando era dona', async () => {
    const s = await scenario();
    const { weddingId, ana, juliana, rocha, emailOf } = s;
    await db.referrer.create({
      data: {
        userId: juliana.userId,
        kind: 'planner',
        referralCode: `indicador-${randomUUID()}`,
        ratePercent: 20,
        status: 'active',
        planner: { create: { creditName: 'Juliana Prado' } },
      },
    });
    await declare(rocha, dayAt(10));
    const [notice] = await notices(ana.userId, weddingId);
    await preference(juliana.userId, weddingId, 'gift', { email: 'immediate' });
    await db.notification.create({
      data: {
        userId: juliana.userId,
        weddingId,
        type: 'gift',
        groupKey: `gift:${weddingId}`,
        count: 1,
        payload: notice.payload as object[],
        updatedAt: dayAt(10),
      },
    });

    expect(await send(s, juliana.userId, 'immediate', dayAt(10, 1))).toEqual({ kind: 'skipped' });
    await emails.sweep({ now: dayAt(20), weddingId });

    expect(await inbox({ to: await emailOf(juliana.userId) })).toEqual([]);
  });

  it('RN11 - quem desligou os presentes não os recebe, e o dia fecha mesmo sem novidade', async () => {
    const s = await scenario();
    const { weddingId, ana, rocha, email } = s;
    await preference(ana.userId, weddingId, 'gift', { email: 'off' });
    await declare(rocha, dayAt(10));

    await emails.sweep({ now: dayAt(20), weddingId });

    expect(await inbox({ to: email })).toEqual([]);
    expect((await state(ana.userId, weddingId))?.lastDigestDate).toEqual(
      new Date(`${DAY}T00:00:00Z`),
    );
  });

  it('RN11 - o aparelho com o push ligado e sem a preferência dos presentes não recebe', async () => {
    const { weddingId, marcos, rocha } = await scenario();
    await http()
      .post('/v1/me/push-subscriptions')
      .set('Cookie', marcos.cookie)
      .set('Origin', APP_ORIGIN)
      .send({
        endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(12).toString('hex')}`,
        keys: { p256dh: 'BPk', auth: 'aut' },
      })
      .expect(201);
    // Como quem ligou o push antes dos presentes: o aparelho, sem a linha `gift`.
    await db.notificationPreference.deleteMany({
      where: { userId: marcos.userId, weddingId, type: 'gift' },
    });
    await declare(rocha, dayAt(10));
    const push = new RsvpPush(
      worker.get(PUSH_STORE),
      { enabled: () => true, send: () => Promise.resolve('sent' as const) },
      worker.get(AppConfigService),
    );
    const send = () =>
      push.send({ userId: marcos.userId, weddingId, type: 'gift', now: new Date() });

    expect(await send()).toEqual({ sent: 0 });
    // O aparelho recebe: com a preferência ligada, sai.
    await preference(marcos.userId, weddingId, 'gift', { push: true });
    expect(await send()).toEqual({ sent: 1 });
  });

  it('RN11 - o push diz só "Novo presente informado", a quem ligou o push dos presentes', async () => {
    const s = await scenario();
    const { weddingId, ana, marcos, juliana, rocha } = s;
    const endpoint = () => `https://fcm.googleapis.com/fcm/send/${randomBytes(12).toString('hex')}`;
    // Ligar o push neste aparelho liga também o dos presentes, para quem é dona.
    for (const cookie of [ana.cookie, juliana.cookie])
      await http()
        .post('/v1/me/push-subscriptions')
        .set('Cookie', cookie)
        .set('Origin', APP_ORIGIN)
        .send({ endpoint: endpoint(), keys: { p256dh: 'BPk', auth: 'aut' } })
        .expect(201);
    expect(
      (
        await db.notificationPreference.findMany({
          where: { weddingId, type: 'gift', push: true },
        })
      ).map((row) => row.userId),
    ).toEqual([ana.userId]);
    await declare(rocha, dayAt(10), { message: 'Segredo' });
    // Quem deixou de ser dona leva a preferência e o aviso antigos, e não o push.
    await preference(juliana.userId, weddingId, 'gift', { push: true });
    await db.notification.create({
      data: {
        userId: juliana.userId,
        weddingId,
        type: 'gift',
        groupKey: `gift:${weddingId}`,
        count: 1,
        payload: [{ declaredGiftId: randomUUID() }],
      },
    });
    const sent: { target: PushTarget; payload: unknown }[] = [];
    const push = new RsvpPush(
      worker.get(PUSH_STORE),
      {
        enabled: () => true,
        send: ({ target, payload }) => {
          sent.push({ target, payload: JSON.parse(payload) });
          return Promise.resolve('sent' as const);
        },
      },
      worker.get(AppConfigService),
    );
    const to = (userId: string) => push.send({ userId, weddingId, type: 'gift', now: new Date() });

    expect(await to(ana.userId)).toEqual({ sent: 1 });
    expect(await to(marcos.userId)).toEqual({ sent: 0 });
    expect(await to(juliana.userId)).toEqual({ sent: 0 });
    expect(sent.map((call) => call.payload)).toEqual([
      {
        title: 'Kore',
        body: 'Novo presente informado',
        tag: `gift:${weddingId}`,
        url: expect.stringContaining('/app/notificacoes'),
      },
    ]);
    await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });
    expect(await to(ana.userId)).toEqual({ sent: 0 });
  });
});
