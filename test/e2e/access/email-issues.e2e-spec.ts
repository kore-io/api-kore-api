import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { CompleteLogin } from '@/modules/access/application/login/complete-login.use-case';
import { MarkEmailIssue } from '@/modules/access/application/account/mark-email-issue.use-case';
import type { EmailIssue } from '@/modules/access/application/ports/email-issues.port';
import {
  USER_ACCOUNTS,
  type UserAccounts,
} from '@/modules/access/application/ports/user-accounts.port';
import { PrismaEmailIssues } from '@/modules/access/infrastructure/backoffice/prisma-email-issues';
import type { Prisma } from '@/generated/prisma/client';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { createTestWorker } from '../support/harness/create-test-worker';
import { signedInUser } from '../support/harness/sessions';

const MINUTE = 60_000;

/** A marca de devolução e reclamação do e-mail da conta (ADR-35; decisão 509; banco real). */
describe('Devoluções e reclamações de e-mail (decisão 509)', () => {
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

  const later = () => new Date(Date.now() + MINUTE);
  const mark = (email: string, issue: EmailIssue, occurredAt = later()) =>
    worker.get(MarkEmailIssue).execute({ emails: [email], issue, occurredAt });
  const issueOf = async (id: string) =>
    (await db.user.findUniqueOrThrow({ where: { id }, select: { emailIssue: true } })).emailIssue;
  const login = (email: string, method: 'email' | 'google') =>
    app.get(CompleteLogin).execute({
      email,
      method,
      providerSubject: method === 'email' ? email : randomUUID(),
      origin: 'none',
      ip: '10.0.0.1',
      now: new Date(),
    });
  const logs = (userId: string) =>
    db.applicationLog.findMany({
      where: { entityId: userId, action: 'user.email_issue_marked' },
      select: { data: true },
    });

  it('509(3) - marca a conta do endereço, sem diferença de maiúsculas, uma vez só, e o log não leva o endereço', async () => {
    const ana = await signedInUser({ app });
    const occurredAt = later();

    await mark(ana.email.toUpperCase(), 'bounce', occurredAt);
    await mark(ana.email, 'bounce', later());

    expect(await db.user.findUniqueOrThrow({ where: { id: ana.userId } })).toMatchObject({
      emailIssue: 'bounce',
      emailIssueAt: occurredAt,
    });
    expect(await logs(ana.userId)).toEqual([{ data: { issue: 'bounce' } }]);
  });

  it('509(3) - endereço sem conta e conta excluída não mudam nada', async () => {
    await mark(`ninguem.${randomUUID()}@kore.local`, 'bounce');
    const ana = await signedInUser({ app });
    await db.user.update({
      where: { id: ana.userId },
      data: { status: 'deleted', deletedAt: new Date() },
    });

    await mark(ana.email, 'complaint');

    expect(await issueOf(ana.userId)).toBeNull();
  });

  it('509(5) - o login com o código tira a devolução; o do Google não', async () => {
    const ana = await signedInUser({ app });
    await mark(ana.email, 'bounce');

    await login(ana.email, 'google');
    expect(await issueOf(ana.userId)).toBe('bounce');

    await login(ana.email, 'email');
    expect(await db.user.findUniqueOrThrow({ where: { id: ana.userId } })).toMatchObject({
      emailIssue: null,
      emailIssueAt: null,
    });
  });

  it('509(5) - a reclamação não sai no login nem vira devolução', async () => {
    const ana = await signedInUser({ app });
    await mark(ana.email, 'bounce');
    await mark(ana.email, 'complaint');

    await login(ana.email, 'email');
    await mark(ana.email, 'bounce');

    expect(await issueOf(ana.userId)).toBe('complaint');
  });

  it('509(5) - a devolução atrasada, anterior ao login com código, não marca, mesmo sem a sessão; a do Google não conta', async () => {
    const before = new Date(Date.now() - MINUTE);
    const ana = await signedInUser({ app });
    await login(ana.email, 'email');
    await db.session.deleteMany({ where: { userId: ana.userId } });
    await mark(ana.email, 'bounce', before);
    expect(await issueOf(ana.userId)).toBeNull();
    await mark(ana.email, 'bounce');
    expect(await issueOf(ana.userId)).toBe('bounce');

    const email = `bia.${randomUUID()}@kore.local`;
    const { user } = await login(email, 'google');
    await mark(email, 'bounce', before);
    expect(await issueOf(user.id)).toBe('bounce');
  });

  it('509(5) - a devolução atrasada tratada antes de a sessão abrir não marca', async () => {
    const ana = await signedInUser({ app });
    await mark(ana.email, 'bounce');
    await app
      .get<UserAccounts>(USER_ACCOUNTS)
      .recordLogin({ userId: ana.userId, now: new Date(), provenEmail: ana.email });

    await mark(ana.email, 'bounce', new Date(Date.now() - MINUTE));

    expect(await issueOf(ana.userId)).toBeNull();
  });

  it('509(5) - o código recebido no endereço antigo não prova o novo', async () => {
    const ana = await signedInUser({ app });
    const email = `nova.${randomUUID()}@kore.local`;
    await db.user.update({ where: { id: ana.userId }, data: { email } });
    await mark(email, 'bounce');

    await app
      .get<UserAccounts>(USER_ACCOUNTS)
      .recordLogin({ userId: ana.userId, now: new Date(), provenEmail: ana.email });

    expect(await db.user.findUniqueOrThrow({ where: { id: ana.userId } })).toMatchObject({
      emailIssue: 'bounce',
      lastEmailLoginAt: null,
    });
  });

  it('509(3) - se o log falha, a marca não fica; a nova tentativa grava os dois', async () => {
    const ana = await signedInUser({ app });
    const failing = {
      $transaction: (work: (tx: Prisma.TransactionClient) => Promise<void>) =>
        db.$transaction((tx) =>
          work({
            $queryRaw: tx.$queryRaw.bind(tx),
            applicationLog: { createMany: () => Promise.reject(new Error('log fora')) },
          } as unknown as Prisma.TransactionClient),
        ),
    } as unknown as BackofficePrismaService;
    const occurredAt = later();

    await expect(
      new PrismaEmailIssues(failing).mark({ email: ana.email, issue: 'bounce', occurredAt }),
    ).rejects.toThrow('log fora');
    expect(await issueOf(ana.userId)).toBeNull();

    await mark(ana.email, 'bounce', occurredAt);
    expect(await issueOf(ana.userId)).toBe('bounce');
    expect(await logs(ana.userId)).toEqual([{ data: { issue: 'bounce' } }]);
  });

  it('509(5) - a troca do e-mail tira a marca; gravar o mesmo e-mail não', async () => {
    const ana = await signedInUser({ app });
    await login(ana.email, 'email');
    await mark(ana.email, 'complaint');

    await db.user.update({ where: { id: ana.userId }, data: { email: ana.email } });
    expect(await issueOf(ana.userId)).toBe('complaint');

    await db.user.update({
      where: { id: ana.userId },
      data: { email: `nova.${randomUUID()}@kore.local` },
    });
    expect(await db.user.findUniqueOrThrow({ where: { id: ana.userId } })).toMatchObject({
      emailIssue: null,
      lastEmailLoginAt: null,
    });
  });
});
