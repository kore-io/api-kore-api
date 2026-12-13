import { DeleteMessageCommand, ReceiveMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import { Logger } from '@nestjs/common';
import type { MarkEmailIssue } from '@/modules/access/application/account/mark-email-issue.use-case';
import { SesFeedbackConsumer } from './ses-feedback.consumer';

const queueUrl = 'https://sqs.sa-east-1.amazonaws.com/111122223333/kore-teste';
const body = (eventType: 'Bounce' | 'Delivery') =>
  JSON.stringify({
    eventType,
    bounce: {
      bounceType: 'Permanent',
      bouncedRecipients: [{ emailAddress: 'ana@kore.local' }],
      timestamp: '2026-12-12T20:00:00.000Z',
    },
  });

/** Uma leva de mensagens; depois, a espera longa que só termina no encerramento. */
function setup({
  messages = [],
  receiveError,
  markError,
}: {
  messages?: { MessageId: string; ReceiptHandle: string; Body: string }[];
  receiveError?: Error;
  markError?: Error;
}) {
  const deleted: (string | undefined)[] = [];
  let polls = 0;
  let idle: () => void;
  const waiting = new Promise<void>((resolve) => (idle = resolve));
  const send = jest.fn((command: unknown, options?: { abortSignal?: AbortSignal }) => {
    if (command instanceof DeleteMessageCommand) {
      deleted.push(command.input.ReceiptHandle);
      return Promise.resolve({});
    }
    expect(command).toBeInstanceOf(ReceiveMessageCommand);
    polls++;
    if (polls === 1 && receiveError) {
      setImmediate(idle);
      return Promise.reject(receiveError);
    }
    if (polls === 1) return Promise.resolve({ Messages: messages });
    idle();
    return new Promise((_resolve, reject) =>
      options?.abortSignal?.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  });
  const execute = jest.fn(() => (markError ? Promise.reject(markError) : Promise.resolve()));
  const destroy = jest.fn();
  const consumer = new SesFeedbackConsumer(
    { client: { send, destroy } as unknown as SQSClient, queueUrl },
    { execute } as unknown as MarkEmailIssue,
  );
  return { consumer, send, execute, deleted, destroy, waiting, polls: () => polls };
}

describe('SesFeedbackConsumer (decisão 509(2))', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  const message = (id: string, text: string) => ({ MessageId: id, ReceiptHandle: id, Body: text });

  it('trata, tira da fila só o que tratou e encerra sem esperar a espera longa', async () => {
    const { consumer, execute, deleted, destroy, waiting } = setup({
      messages: [
        message('devolveu', body('Bounce')),
        message('entregue', body('Delivery')),
        message('quebrada', 'ana@kore.local'),
      ],
    });

    consumer.onApplicationBootstrap();
    await waiting;
    await consumer.onModuleDestroy();

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith({
      issue: 'bounce',
      emails: ['ana@kore.local'],
      occurredAt: new Date('2026-12-12T20:00:00.000Z'),
    });
    expect(deleted).toEqual(['devolveu', 'entregue']);
    expect(destroy).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).toContain('quebrada');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ana@');
  });

  it('com o banco fora, a mensagem fica na fila', async () => {
    const { consumer, deleted, waiting } = setup({
      messages: [message('devolveu', body('Bounce'))],
      markError: new Error('falhou para ana@kore.local'),
    });

    consumer.onApplicationBootstrap();
    await waiting;
    await consumer.onModuleDestroy();

    expect(deleted).toEqual([]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ana@');
  });

  it('com a fila fora, espera antes de tentar de novo e encerra na hora', async () => {
    const { consumer, waiting, polls } = setup({
      receiveError: Object.assign(new Error('x'), { name: 'TimeoutError' }),
    });

    consumer.onApplicationBootstrap();
    await waiting;
    await consumer.onModuleDestroy();

    expect(polls()).toBe(1);
    expect(warn).toHaveBeenCalledWith('Fila do SES indisponível: TimeoutError');
  });

  it('sem a fila (local e test), não faz nada', async () => {
    const execute = jest.fn();
    const consumer = new SesFeedbackConsumer(null, { execute } as unknown as MarkEmailIssue);
    consumer.onApplicationBootstrap();
    await consumer.onModuleDestroy();
    expect(execute).not.toHaveBeenCalled();
  });
});
