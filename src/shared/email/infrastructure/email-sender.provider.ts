import type { FactoryProvider } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { EMAIL_SENDER, type EmailSender } from '@/shared/email/application/email-sender.port';
import { createSesClient, SesEmailSender } from './ses-email-sender';
import { SmtpEmailSender } from './smtp-email-sender';

/** O envio de e-mail escolhido pelo EMAIL_PROVIDER, igual na API e no worker. */
export const emailSenderProvider: FactoryProvider<EmailSender> = {
  provide: EMAIL_SENDER,
  inject: [AppConfigService],
  useFactory: (config: AppConfigService): EmailSender => {
    if (config.get({ key: 'EMAIL_PROVIDER' }) === 'smtp') return new SmtpEmailSender(config);
    // O schema já exigiu a região e a credencial com EMAIL_PROVIDER=ses.
    return new SesEmailSender({
      from: config.get({ key: 'EMAIL_FROM' }),
      replyTo: config.get({ key: 'EMAIL_REPLY_TO' }),
      configurationSet: config.get({ key: 'SES_CONFIGURATION_SET' }) ?? '',
      client: createSesClient({
        region: config.get({ key: 'SES_REGION' }) ?? '',
        accessKeyId: config.get({ key: 'AWS_ACCESS_KEY_ID' }) ?? '',
        secretAccessKey: config.get({ key: 'AWS_SECRET_ACCESS_KEY' }) ?? '',
      }),
    });
  },
};
