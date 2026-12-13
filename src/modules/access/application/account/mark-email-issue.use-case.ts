import { Inject, Injectable } from '@nestjs/common';
import {
  EMAIL_ISSUES,
  type EmailIssue,
  type EmailIssues,
} from '@/modules/access/application/ports/email-issues.port';

/** Marca o e-mail que devolveu de vez ou reclamou (ADR-35; decisão 509(3)). */
@Injectable()
export class MarkEmailIssue {
  constructor(@Inject(EMAIL_ISSUES) private readonly issues: EmailIssues) {}

  async execute({
    emails,
    issue,
    occurredAt,
  }: {
    emails: readonly string[];
    issue: EmailIssue;
    occurredAt: Date;
  }): Promise<void> {
    for (const email of emails) await this.issues.mark({ email, issue, occurredAt });
  }
}
