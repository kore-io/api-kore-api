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
} from '@/modules/billing/application/ports/account-deletion-mailer.port';
import {
  accountDeletionContactMovedEmail,
  accountDeletionAccessEndedEmail,
  accountDeletionCompletedEmail,
  accountDeletionEveEmail,
  accountDeletionOtherOwnerEmail,
  accountDeletionRequestedEmail,
} from './templates/account-deletion.email';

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

  requested({ notice }: { notice: AccountDeletionRequestedNotice }): Promise<void> {
    return this.outbox.enqueue({
      message: accountDeletionRequestedEmail({ notice, url: this.url() }),
      priority: 'default',
    });
  }

  otherOwner({ notice }: { notice: AccountDeletionOtherOwnerNotice }): Promise<void> {
    return this.outbox.enqueue({
      message: accountDeletionOtherOwnerEmail({ notice, url: this.url() }),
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

  private url(): string {
    return new URL(ACCOUNT_PATH, this.appUrl).toString();
  }
}
