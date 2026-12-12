import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import type { DataExportMailer } from '@/modules/access/application/ports/data-export-mailer.port';
import { DATA_EXPORT_PATH } from '@/modules/access/domain/account/data-export';
import { dataExportLinkEmail } from './templates/email-change.email';

@Injectable()
export class OutboxDataExportMailer implements DataExportMailer {
  private readonly appUrl: string;

  constructor(
    @Inject(EMAIL_OUTBOX) private readonly outbox: EmailOutbox,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' }).replace(/\/+$/, '');
  }

  link({ to, name, token, expiresAt }: Parameters<DataExportMailer['link']>[0]): Promise<void> {
    return this.outbox.enqueue({
      message: dataExportLinkEmail({
        to,
        name,
        url: `${this.appUrl}${DATA_EXPORT_PATH}#t=${token}`,
        expiresAt,
      }),
      priority: 'default',
    });
  }
}
