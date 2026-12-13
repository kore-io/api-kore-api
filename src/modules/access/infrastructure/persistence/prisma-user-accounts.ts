import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/shared/database/prisma.service';
import type {
  UserAccount,
  UserAccounts,
} from '@/modules/access/application/ports/user-accounts.port';
import { EmailReservedError } from '@/modules/access/domain/account/email-change';
import { activeEmail } from '@/shared/kernel/account/active-email';

const ACCOUNT_FIELDS = { id: true, email: true, status: true } as const;

/** Achada pelo e-mail, então o e-mail não é nulo (só a lápide o tem nulo). */
const toAccount = (row: { id: string; email: string | null; status: UserAccount['status'] }) => ({
  ...row,
  email: activeEmail(row),
});

@Injectable()
export class PrismaUserAccounts implements UserAccounts {
  constructor(private readonly prisma: PrismaService) {}

  async findByEmail({ email }: { email: string }): Promise<UserAccount | null> {
    const found = await this.prisma.user.findUnique({ where: { email }, select: ACCOUNT_FIELDS });
    return found && toAccount(found);
  }

  async createOrGet({
    email,
    now,
  }: {
    email: string;
    now: Date;
  }): Promise<{ account: UserAccount; created: boolean }> {
    const existing = await this.findByEmail({ email });
    if (existing) return { account: existing, created: false };
    try {
      return await this.prisma.$transaction(async (tx) => {
        // A mesma trava por e-mail da troca (Conta RN03): a reserva é conferida e a
        // conta criada sem uma troca passar no meio.
        await tx.$queryRaw`SELECT 1 FROM lock_login_email(${email}::citext)`;
        const found = await tx.user.findUnique({ where: { email }, select: ACCOUNT_FIELDS });
        if (found) return { account: toAccount(found), created: false };
        const [{ reserved }] = await tx.$queryRaw<[{ reserved: boolean }]>`
          SELECT email_is_reserved(${email}::citext, ${now}::timestamptz, NULL) AS reserved`;
        if (reserved) throw new EmailReservedError();
        const account = await tx.user.create({ data: { email }, select: ACCOUNT_FIELDS });
        return { account: toAccount(account), created: true };
      });
    } catch (error) {
      // Outro login do mesmo e-mail criou a conta entre a leitura e a escrita.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const account = await this.findByEmail({ email });
        if (account) return { account, created: false };
      }
      throw error;
    }
  }

  async ensureIdentity({
    userId,
    provider,
    providerSubject,
  }: {
    userId: string;
    provider: 'email' | 'google';
    providerSubject: string;
  }): Promise<void> {
    // Nos 7 dias da exclusão da conta, entrar continua liberado, mas o login não
    // grava método novo (Conta RN09). A mesma trava por e-mail do pedido da
    // exclusão: ou o pedido valeu antes e este login o vê, ou espera este login.
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
      if (!user) return;
      await tx.$queryRaw`SELECT 1 FROM lock_login_email(${user.email}::citext)`;
      // A função, e não a tabela: o login ainda não tem sessão, e a RLS não mostra o pedido.
      const [{ open }] = await tx.$queryRaw<{ open: boolean }[]>`
        SELECT account_deletion_open(${userId}::uuid) AS open`;
      if (open) return;
      await tx.authIdentity.createMany({
        data: [{ userId, provider, providerSubject }],
        skipDuplicates: true,
      });
    });
  }

  async keepLoginIfEmailUnchanged({
    userId,
    email,
    sessionId,
    provider,
    providerSubject,
    now,
  }: Parameters<UserAccounts['keepLoginIfEmailUnchanged']>[0]): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // A troca do e-mail (e o Cancelar) pega a mesma trava: ou valeu antes e
      // este login a vê, ou espera este login e derruba a sessão dele.
      await tx.$queryRaw`SELECT 1 FROM lock_login_email(${email}::citext)`;
      const same = await tx.user.count({ where: { id: userId, email } });
      if (same > 0) return true;
      await tx.session.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.authIdentity.deleteMany({ where: { userId, provider, providerSubject } });
      return false;
    });
  }

  async recordLogin({
    userId,
    now,
    provenEmail,
  }: Parameters<UserAccounts['recordLogin']>[0]): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { lastLoginAt: now } });
    if (provenEmail === null) return;
    // A data antes da marca: entre as duas, a devolução atrasada já não marca.
    await this.prisma.user.updateMany({
      where: { id: userId, email: provenEmail },
      data: { lastEmailLoginAt: now },
    });
    await this.prisma.user.updateMany({
      where: { id: userId, email: provenEmail, emailIssue: 'bounce' },
      data: { emailIssue: null, emailIssueAt: null },
    });
  }
}
