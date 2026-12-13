import { SQSClient } from '@aws-sdk/client-sqs';
import type { FactoryProvider } from '@nestjs/common';
import { MarkEmailIssue } from '@/modules/access/application/account/mark-email-issue.use-case';
import { AppConfigService } from '@/shared/config/app-config.service';
import { SesFeedbackConsumer } from './ses-feedback.consumer';

/** Acima dos 20 s da espera longa. */
const REQUEST_TIMEOUT_MS = 30_000;

export const sesFeedbackConsumerProvider: FactoryProvider<SesFeedbackConsumer> = {
  provide: SesFeedbackConsumer,
  inject: [AppConfigService, MarkEmailIssue],
  useFactory: (config: AppConfigService, markEmailIssue: MarkEmailIssue) => {
    const queueUrl = config.get({ key: 'SES_FEEDBACK_QUEUE_URL' });
    if (config.get({ key: 'EMAIL_PROVIDER' }) !== 'ses' || !queueUrl)
      return new SesFeedbackConsumer(null, markEmailIssue);
    const { origin, hostname } = new URL(queueUrl);
    const client = new SQSClient({
      // O schema só aceita https://sqs.<região>.amazonaws.com/…
      region: hostname.split('.')[1],
      endpoint: origin,
      credentials: {
        accessKeyId: config.get({ key: 'AWS_ACCESS_KEY_ID' }) ?? '',
        secretAccessKey: config.get({ key: 'AWS_SECRET_ACCESS_KEY' }) ?? '',
      },
      requestHandler: {
        connectionTimeout: 2_000,
        requestTimeout: REQUEST_TIMEOUT_MS,
        throwOnRequestTimeout: true,
      },
    });
    return new SesFeedbackConsumer({ client, queueUrl }, markEmailIssue);
  },
};
