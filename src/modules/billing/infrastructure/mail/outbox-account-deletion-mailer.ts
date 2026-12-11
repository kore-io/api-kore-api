import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import type {
  AccountDeletionMailer,
  AccountDeletionOtherOwnerNotice,
  AccountDeletionRequestedNotice,
} from '@/modules/billing/application/ports/account-deletion-mailer.port';
import {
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

  private url(): string {
    return new URL(ACCOUNT_PATH, this.appUrl).toString();
  }
}
