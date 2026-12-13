import { DeleteMessageCommand, ReceiveMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import { Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MarkEmailIssue } from '@/modules/access/application/account/mark-email-issue.use-case';
import { awsErrorType } from '@/shared/aws/aws-error-type';
import { readSesFeedback } from './ses-feedback';

const LONG_POLL_SECONDS = 20;
const BATCH_SIZE = 10;
const RETRY_DELAY_MS = 30_000;

/** A fila do SQS com as devoluções e reclamações do SES. */
export interface SesFeedbackQueue {
  client: SQSClient;
  queueUrl: string;
}

/**
 * Lê a fila no worker, sem rota pública (decisão 509(2)). A mensagem só sai da
 * fila depois de tratada: a que falha volta e, depois das tentativas, vai para a
 * fila de mortas. No log, só o tipo do erro e o id da mensagem. Sem a fila (local
 * e test, com SMTP), não faz nada.
 */
export class SesFeedbackConsumer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('SesFeedback');
  private readonly stopping = new AbortController();
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly queue: SesFeedbackQueue | null,
    private readonly markEmailIssue: MarkEmailIssue,
  ) {}

  onApplicationBootstrap(): void {
    if (this.queue) this.running = this.run(this.queue);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping.abort();
    await this.running;
    this.queue?.client.destroy();
  }

  private async run(queue: SesFeedbackQueue): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      try {
        await this.poll(queue);
      } catch (error) {
        if (signal.aborted) return;
        this.logger.warn(`Fila do SES indisponível: ${awsErrorType({ error })}`);
        await sleep(RETRY_DELAY_MS, undefined, { signal }).catch(() => undefined);
      }
    }
  }

  private async poll({ client, queueUrl }: SesFeedbackQueue): Promise<void> {
    const { Messages = [] } = await client.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: BATCH_SIZE,
        WaitTimeSeconds: LONG_POLL_SECONDS,
      }),
      { abortSignal: this.stopping.signal },
    );
    for (const message of Messages) {
      try {
        const feedback = readSesFeedback({ body: message.Body ?? '' });
        if (feedback) await this.markEmailIssue.execute(feedback);
      } catch (error) {
        this.logger.warn(
          `Mensagem ${message.MessageId ?? '?'} do SES não tratada: ${awsErrorType({ error })}`,
        );
        continue;
      }
      await client.send(
        new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle }),
      );
    }
  }
}
