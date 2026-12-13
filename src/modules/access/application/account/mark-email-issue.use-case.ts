import { Inject, Injectable } from '@nestjs/common';
import {
  EMAIL_ISSUES,
  type EmailIssue,
  type EmailIssues,
} from '@/modules/access/application/ports/email-issues.port';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';

/**
 * Marca o e-mail que devolveu de vez ou reclamou (ADR-35; decisão 509(3)). O log
 * leva a conta e o tipo, nunca o endereço.
 */
@Injectable()
export class MarkEmailIssue {
  constructor(
    @Inject(EMAIL_ISSUES) private readonly issues: EmailIssues,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({
    emails,
    issue,
    occurredAt,
  }: {
    emails: readonly string[];
    issue: EmailIssue;
    occurredAt: Date;
  }): Promise<void> {
    for (const email of emails) {
      const userId = await this.issues.mark({ email, issue, occurredAt });
      if (!userId) continue;
      await this.log.record({
        entry: {
          action: 'user.email_issue_marked',
          actorKind: 'system',
          entityType: 'user',
          entityId: userId,
          data: { issue },
        },
      });
    }
  }
}
