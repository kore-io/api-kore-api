import type { SESv2ClientConfig } from '@aws-sdk/client-sesv2';
import { inspect } from 'node:util';
import { emailSenderProvider } from './email-sender.provider';
import { createSesClient, SesEmailSender, SesError } from './ses-email-sender';
import { SmtpEmailSender } from './smtp-email-sender';

const message = {
  to: 'ana@kore.local',
  subject: 'Seu código de acesso é 123456',
  text: 'Olá, Ana',
  html: '<p>Olá, Ana</p>',
};

interface SesCall {
  method: string;
  hostname: string;
  path: string;
  body: unknown;
}

/** O SES simulado no lugar da rede: o SDK de verdade assina, serializa e lê a resposta. */
function senderWith(reply: { status?: number; type?: string; body?: object } | Error = {}) {
  const calls: SesCall[] = [];
  const requestHandler = {
    handle: (request: { method: string; hostname: string; path: string; body?: string }) => {
      calls.push({
        method: request.method,
        hostname: request.hostname,
        path: request.path,
        body: request.body ? (JSON.parse(request.body) as unknown) : undefined,
      });
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve({
        response: {
          statusCode: reply.status ?? 200,
          headers: {
            'content-type': 'application/json',
            ...(reply.type && { 'x-amzn-errortype': reply.type }),
          },
          body: Buffer.from(JSON.stringify(reply.body ?? { MessageId: 'm1' })),
        },
      });
    },
  } as unknown as NonNullable<SESv2ClientConfig['requestHandler']>;
  const sender = new SesEmailSender({
    from: 'Kore <nao-responda@kore.com.br>',
    replyTo: 'suporte@kore.com.br',
    configurationSet: 'kore-teste',
    client: createSesClient({
      region: 'sa-east-1',
      accessKeyId: 'AKIAEXEMPLO',
      secretAccessKey: 'segredo-de-teste',
      requestHandler,
    }),
  });
  return { sender, calls };
}

const failureOf = async (promise: Promise<unknown>): Promise<SesError> => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SesError);
  return error as SesError;
};

describe('SesEmailSender (ADR-35)', () => {
  it('envia do nao-responda, com a resposta indo ao suporte', async () => {
    const { sender, calls } = senderWith();

    await sender.send({ message });

    const utf8 = (Data: string) => ({ Data, Charset: 'UTF-8' });
    expect(calls).toEqual([
      {
        method: 'POST',
        hostname: 'email.sa-east-1.amazonaws.com',
        path: '/v2/email/outbound-emails',
        body: {
          FromEmailAddress: 'Kore <nao-responda@kore.com.br>',
          ReplyToAddresses: ['suporte@kore.com.br'],
          ConfigurationSetName: 'kore-teste',
          Destination: { ToAddresses: ['ana@kore.local'] },
          Content: {
            Simple: {
              Subject: utf8(message.subject),
              Body: { Text: utf8(message.text), Html: utf8(message.html) },
            },
          },
        },
      },
    ]);
  });

  it('sem HTML, envia só o texto', async () => {
    const { sender, calls } = senderWith();

    await sender.send({ message: { to: message.to, subject: 'Assunto', text: 'Corpo' } });

    expect(calls[0].body).toMatchObject({
      Content: { Simple: { Body: { Text: { Data: 'Corpo', Charset: 'UTF-8' } } } },
    });
    expect(JSON.stringify(calls[0].body)).not.toContain('Html');
  });

  it.each([
    ['sem resposta no prazo', Object.assign(new Error('prazo'), { name: 'TimeoutError' })],
    ['erro 500', { status: 500, type: 'InternalServiceErrorException', body: {} }],
    ['limite de envio', { status: 429, type: 'TooManyRequestsException', body: {} }],
  ])('não repete por conta própria (%s): quem repete é a fila', async (_label, reply) => {
    const { sender, calls } = senderWith(reply);

    await failureOf(sender.send({ message }));

    expect(calls).toHaveLength(1);
  });

  it('o erro leva só o tipo: nem o destinatário, nem o código, nem a credencial', async () => {
    const { sender } = senderWith({
      status: 400,
      type: 'MessageRejected',
      body: { message: 'Email address is not verified: ana@kore.local' },
    });

    const error = await failureOf(sender.send({ message }));

    expect(error.name).toBe('MessageRejected');
    expect(error.cause).toBeUndefined();
    const shown = `${inspect(error, { depth: 10, showHidden: true })} ${error.stack}`;
    for (const secret of ['ana@', '123456', 'AKIAEXEMPLO', 'segredo-de-teste', '$metadata'])
      expect(shown).not.toContain(secret);
  });

  it('Backoffice - cobrança RN10 - o Testar conexão lê a conta, sem enviar', async () => {
    const { sender, calls } = senderWith({ body: { SendingEnabled: true } });

    await sender.ping();

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual(['GET /v2/email/account']);
  });

  it('Backoffice - cobrança RN10 - com o envio desligado na conta, o teste falha', async () => {
    const { sender } = senderWith({ body: { SendingEnabled: false } });

    expect((await failureOf(sender.ping())).name).toBe('SendingDisabled');
  });
});

describe('emailSenderProvider', () => {
  const build = (env: Record<string, unknown>) =>
    emailSenderProvider.useFactory({
      get: ({ key }: { key: string }) => env[key],
    });

  it('escolhe o adaptador pelo EMAIL_PROVIDER', () => {
    const smtp = { EMAIL_PROVIDER: 'smtp', EMAIL_FROM: 'x', SMTP_HOST: 'localhost' };
    const ses = {
      EMAIL_PROVIDER: 'ses',
      SES_REGION: 'sa-east-1',
      AWS_ACCESS_KEY_ID: 'a',
      AWS_SECRET_ACCESS_KEY: 'b',
    };
    expect(build(smtp)).toBeInstanceOf(SmtpEmailSender);
    expect(build(ses)).toBeInstanceOf(SesEmailSender);
  });

  it('leva remetente, resposta e configuration set cada um da sua variável', () => {
    const sender = build({
      EMAIL_PROVIDER: 'ses',
      SES_REGION: 'sa-east-1',
      EMAIL_FROM: 'remetente',
      EMAIL_REPLY_TO: 'resposta',
      SES_CONFIGURATION_SET: 'conjunto',
    });
    expect(sender).toMatchObject({
      from: 'remetente',
      replyTo: 'resposta',
      configurationSet: 'conjunto',
    });
  });
});
