import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import { maskEmail } from '@/shared/kernel/text/mask-email';
import type { EmailChangeMailer } from '@/modules/access/application/ports/email-change-mailer.port';
import { EMAIL_CHANGE_CANCEL_PATH } from '@/modules/access/domain/account/email-change';
import {
  emailAddressInUseEmail,
  emailChangeCodeEmail,
  emailChangedNoticeEmail,
  invitationRevokedByEmailChangeEmail,
} from './templates/email-change.email';

/**
 * O código (e o aviso de endereço em uso, que sai no lugar dele) vai pela fila
 * prioritária, como o do login; o resto, pela comum.
 */
@Injectable()
export class OutboxEmailChangeMailer implements EmailChangeMailer {
  private readonly appUrl: string;

  constructor(
    @Inject(EMAIL_OUTBOX) private readonly outbox: EmailOutbox,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' }).replace(/\/+$/, '');
  }

  code({ to, code }: { to: string; code: string }): Promise<void> {
    return this.outbox.enqueue({ message: emailChangeCodeEmail({ to, code }), priority: 'login' });
  }

  addressInUse({ to }: { to: string }): Promise<void> {
    return this.outbox.enqueue({ message: emailAddressInUseEmail({ to }), priority: 'login' });
  }

  changed({
    to,
    name,
    newEmail,
    cancelToken,
    cancelExpiresAt,
  }: Parameters<EmailChangeMailer['changed']>[0]): Promise<void> {
    return this.outbox.enqueue({
      message: emailChangedNoticeEmail({
        to,
        name,
        newEmailMasked: maskEmail(newEmail),
        cancelUrl: `${this.appUrl}${EMAIL_CHANGE_CANCEL_PATH}#t=${cancelToken}`,
        cancelExpiresAt,
      }),
      priority: 'default',
    });
  }

  invitationRevoked({
    to,
    inviterName,
    invitedEmail,
  }: Parameters<EmailChangeMailer['invitationRevoked']>[0]): Promise<void> {
    return this.outbox.enqueue({
      message: invitationRevokedByEmailChangeEmail({
        to,
        inviterName,
        invitedEmail,
        appUrl: this.appUrl,
      }),
      priority: 'default',
    });
  }
}
