import {
  GetAccountCommand,
  SendEmailCommand,
  SESv2Client,
  type SESv2ClientConfig,
} from '@aws-sdk/client-sesv2';
import type { OnModuleDestroy } from '@nestjs/common';
import { awsErrorType } from '@/shared/aws/aws-error-type';
import type { EmailMessage, EmailSender } from '@/shared/email/application/email-sender.port';

const CONNECTION_TIMEOUT_MS = 2_000;
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Falha do SES. Sem a mensagem nem o `cause` do SDK, que podem trazer o e-mail
 * do destinatário; o `name` é o tipo do erro, que é o que a fila e o Testar
 * conexão registram.
 */
export class SesError extends Error {
  constructor({ type }: { type: string }) {
    super(`Amazon SES: falha (${type}).`);
    this.name = type;
  }
}

/**
 * O cliente do SDK, com endereço e credencial explícitos, como o do KMS. Sem
 * repetição no SDK: no envio sem resposta o SES pode já ter aceitado o e-mail, e
 * quem repete é a fila (EMAIL_JOB_OPTIONS), como no SMTP.
 */
export function createSesClient({
  region,
  accessKeyId,
  secretAccessKey,
  requestHandler,
}: {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Só dos testes: responde no lugar da rede. */
  requestHandler?: SESv2ClientConfig['requestHandler'];
}): SESv2Client {
  return new SESv2Client({
    region,
    endpoint: `https://email.${region}.amazonaws.com`,
    credentials: { accessKeyId, secretAccessKey },
    maxAttempts: 1,
    requestHandler: requestHandler ?? {
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      requestTimeout: REQUEST_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  });
}

/** Adaptador do Amazon SES (ADR-35), em homologação e produção. */
export class SesEmailSender implements EmailSender, OnModuleDestroy {
  private readonly client: SESv2Client;
  private readonly from: string;
  private readonly replyTo: string;
  private readonly configurationSet: string;

  constructor({
    client,
    from,
    replyTo,
    configurationSet,
  }: {
    client: SESv2Client;
    from: string;
    replyTo: string;
    configurationSet: string;
  }) {
    this.client = client;
    this.from = from;
    this.replyTo = replyTo;
    this.configurationSet = configurationSet;
  }

  async send({ message }: { message: EmailMessage }): Promise<void> {
    const content = (data: string) => ({ Data: data, Charset: 'UTF-8' });
    await this.call(() =>
      this.client.send(
        new SendEmailCommand({
          FromEmailAddress: this.from,
          ReplyToAddresses: [this.replyTo],
          ConfigurationSetName: this.configurationSet,
          Destination: { ToAddresses: [message.to] },
          Content: {
            Simple: {
              Subject: content(message.subject),
              Body: {
                Text: content(message.text),
                ...(message.html && { Html: content(message.html) }),
              },
            },
          },
        }),
      ),
    );
  }

  /** Lê o estado da conta, sem enviar: a credencial vale e o envio está ligado. */
  async ping(): Promise<void> {
    const account = await this.call(() => this.client.send(new GetAccountCommand({})));
    if (!account.SendingEnabled) throw new SesError({ type: 'SendingDisabled' });
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }

  private async call<T>(send: () => Promise<T>): Promise<T> {
    try {
      return await send();
    } catch (error) {
      throw new SesError({ type: awsErrorType({ error }) });
    }
  }
}
