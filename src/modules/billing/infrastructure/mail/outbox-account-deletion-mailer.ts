import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import type {
  AccountDeletionAccessEndedNotice,
  AccountDeletionContactMovedNotice,
  AccountDeletionCompletedNotice,
  AccountDeletionEveNotice,
  AccountDeletionMailer,
  AccountDeletionOtherOwnerNotice,
  AccountDeletionRequestedNotice,
  OrganizationOwnerChangedNotice,
} from '@/modules/billing/application/ports/account-deletion-mailer.port';
import {
  accountDeletionContactMovedEmail,
  accountDeletionAccessEndedEmail,
  accountDeletionCompletedEmail,
  accountDeletionEveEmail,
  accountDeletionOtherOwnerEmail,
  accountDeletionRequestedEmail,
  organizationOwnerChangedEmail,
} from './templates/account-deletion.email';

/** A etiqueta do "pedido recebido": o worker a lê quando o e-mail sai ou a fila desiste (RN19). */
export const ACCOUNT_DELETION_REQUESTED_EMAIL_TAG = 'account_deletion_requested';

/** A tela "Minha conta", onde fica o Cancelar a exclusão. */
const ACCOUNT_PATH = '/conta';

@Injectable()
export class OutboxAccountDeletionMailer implements AccountDeletionMailer {
  private readonly appUrl: string;

  constructor(
    @Inject(EMAIL_OUTBOX) private readonly outbox: EmailOutbox,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' });
  }

  requested({ notice, now }: { notice: AccountDeletionRequestedNotice; now: Date }): Promise<void> {
    return this.outbox.enqueue({
      message: accountDeletionRequestedEmail({ notice, url: this.url(), now }),
      priority: 'default',
      tag: {
        kind: ACCOUNT_DELETION_REQUESTED_EMAIL_TAG,
        data: { requestId: notice.requestId },
      },
    });
  }

  otherOwner({
    notice,
    now,
  }: {
    notice: AccountDeletionOtherOwnerNotice;
    now: Date;
  }): Promise<void> {
    return this.outbox.enqueue({
      message: accountDeletionOtherOwnerEmail({
        notice,
        // Quem já pediu a exclusão vai direto ao Cancelar; os outros, ao Kore.
        url: notice.outcome === 'deleted' ? this.url() : this.appUrl,
        now,
      }),
      priority: 'default',
    });
  }

  eve({ notice, now }: { notice: AccountDeletionEveNotice; now: Date }): Promise<void> {
    return this.outbox.enqueue({
      message: accountDeletionEveEmail({ notice, url: this.url(), now }),
      priority: 'default',
    });
  }

  accessEnded({
    notice,
    now,
  }: {
    notice: AccountDeletionAccessEndedNotice;
    now: Date;
  }): Promise<void> {
    return this.outbox.enqueue({
      message: accountDeletionAccessEndedEmail({ notice, now }),
      priority: 'default',
    });
  }

  completed({ notice }: { notice: AccountDeletionCompletedNotice }): Promise<void> {
    return this.outbox.enqueue({
      message: accountDeletionCompletedEmail({ notice }),
      priority: 'default',
    });
  }

  contactMoved({ notice }: { notice: AccountDeletionContactMovedNotice }): Promise<void> {
    return this.outbox.enqueue({
      message: accountDeletionContactMovedEmail({ notice }),
      priority: 'default',
    });
  }

  organizationOwnerChanged({ notice }: { notice: OrganizationOwnerChangedNotice }): Promise<void> {
    return this.outbox.enqueue({
      message: organizationOwnerChangedEmail({ notice }),
      priority: 'default',
    });
  }

  private url(): string {
    return new URL(ACCOUNT_PATH, this.appUrl).toString();
  }
}
