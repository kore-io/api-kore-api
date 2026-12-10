import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import type {
  EventStaffInvitationEmail,
  EventStaffMailer,
} from '@/modules/access/application/ports/event-staff-mailer.port';
import { eventStaffInvitationEmail } from './templates/event-staff-invitation.email';

/** Rota do app que abre o convite da equipe (decisão 459(3)). */
export const EVENT_STAFF_INVITATION_PATH = '/convite-equipe';

@Injectable()
export class OutboxEventStaffMailer implements EventStaffMailer {
  private readonly appUrl: string;

  constructor(
    @Inject(EMAIL_OUTBOX) private readonly outbox: EmailOutbox,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' });
  }

  async send({ email }: { email: EventStaffInvitationEmail }): Promise<void> {
    const path = `${EVENT_STAFF_INVITATION_PATH}/${encodeURIComponent(email.token)}`;
    await this.outbox.enqueue({
      message: eventStaffInvitationEmail({ email, url: new URL(path, this.appUrl).toString() }),
      priority: 'default',
    });
  }
}
