import { Injectable } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type { EmailIssues } from '@/modules/access/application/ports/email-issues.port';

/** Pela conexão do backoffice: o worker não age por uma pessoa. */
@Injectable()
export class PrismaEmailIssues implements EmailIssues {
  constructor(private readonly prisma: BackofficePrismaService) {}

  async mark({ email, issue, occurredAt }: Parameters<EmailIssues['mark']>[0]): Promise<void> {
    // A marca e o log valem juntos: se o log falha, a mensagem volta e refaz os dois.
    await this.prisma.$transaction(async (tx) => {
      // A fila pode atrasar e repetir: a devolução anterior a um login com código
      // não marca, porque o código chegou (509(5)); e a reclamação, que só sai na
      // troca do e-mail, não vira devolução.
      const [marked] = await tx.$queryRaw<{ id: string }[]>`
        UPDATE users u
        SET email_issue = ${issue}::email_issue, email_issue_at = ${occurredAt}::timestamptz,
            updated_at = now()
        WHERE u.email = ${email}::citext AND u.status <> 'deleted'
          AND u.email_issue IS DISTINCT FROM ${issue}::email_issue
          AND (${issue} = 'complaint' OR (
            u.email_issue IS NULL
            AND (u.last_email_login_at IS NULL
              OR u.last_email_login_at < ${occurredAt}::timestamptz)))
        RETURNING u.id`;
      if (!marked) return;
      await tx.applicationLog.createMany({
        data: [
          {
            action: 'user.email_issue_marked',
            actorKind: 'system',
            entityType: 'user',
            entityId: marked.id,
            data: { issue },
          },
        ],
      });
    });
  }
}
