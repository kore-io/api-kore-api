import type { KMSClientConfig } from '@aws-sdk/client-kms';
import { randomBytes } from 'node:crypto';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { inspect } from 'node:util';
import type { FieldCipherContext } from '@/shared/crypto/application/field-cipher.port';
import { aesGcmDecrypt } from './aes-gcm';
import { AwsKeyManagement, createKmsClient, KeyManagementError } from './aws-key-management';
import { EnvelopeFieldCipher } from './envelope-field-cipher';
import { LocalKeyManagement } from './local-key-management';

const keyArn = 'arn:aws:kms:sa-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab';
const otherArn = 'arn:aws:kms:sa-east-1:111122223333:key/99999999-12ab-34cd-56ef-1234567890ab';
const secretAccessKey = 'segredo-que-nunca-sai-em-erro';

interface KmsCall {
  operation: string;
  hostname: string;
  body: Record<string, unknown> & { EncryptionContext?: Record<string, string> };
}
interface Reply {
  status?: number;
  body: Record<string, unknown>;
}

/**
 * O AWS KMS simulado no lugar da rede: o SDK de verdade assina, serializa,
 * repete e lê a resposta. Guarda a chave e o contexto dentro do "cifrado".
 */
function fakeKms({ reply }: { reply?: (call: KmsCall, attempt: number) => Reply | Error } = {}) {
  const calls: KmsCall[] = [];
  const answer = ({ operation, body }: KmsCall): Reply => {
    if (operation === 'GenerateDataKey') {
      const plaintext = randomBytes(32);
      const blob = Buffer.from(
        JSON.stringify({
          key: plaintext.toString('base64'),
          arn: body.KeyId,
          context: body.EncryptionContext,
        }),
      );
      return {
        body: {
          KeyId: body.KeyId,
          Plaintext: plaintext.toString('base64'),
          CiphertextBlob: blob.toString('base64'),
        },
      };
    }
    const sealed = JSON.parse(
      Buffer.from(body.CiphertextBlob as string, 'base64').toString(),
    ) as Record<string, unknown>;
    if (sealed.arn !== body.KeyId)
      return { status: 400, body: { __type: 'IncorrectKeyException', message: 'chave errada' } };
    if (JSON.stringify(sealed.context) !== JSON.stringify(body.EncryptionContext))
      return { status: 400, body: { __type: 'InvalidCiphertextException' } };
    return { body: { KeyId: sealed.arn, Plaintext: sealed.key } };
  };
  const requestHandler = {
    handle: (
      request: { headers: Record<string, string>; hostname: string; body: string | Uint8Array },
      options?: { abortSignal?: AbortSignal },
    ) => {
      const call: KmsCall = {
        operation: request.headers['x-amz-target'].split('.')[1],
        hostname: request.hostname,
        body: JSON.parse(Buffer.from(request.body).toString()) as KmsCall['body'],
      };
      calls.push(call);
      if (options?.abortSignal?.aborted)
        return Promise.reject(Object.assign(new Error('cancelada'), { name: 'AbortError' }));
      const result = reply?.(call, calls.length) ?? answer(call);
      if (result instanceof Error) return Promise.reject(result);
      return Promise.resolve({
        response: {
          statusCode: result.status ?? 200,
          headers: { 'content-type': 'application/x-amz-json-1.1' },
          body: Buffer.from(JSON.stringify(result.body)),
        },
      });
    },
  } as unknown as NonNullable<KMSClientConfig['requestHandler']>;
  return { calls, requestHandler };
}

function awsKms({
  fake = fakeKms(),
  arn = keyArn,
  appEnv = 'homolog' as const,
}: {
  fake?: ReturnType<typeof fakeKms>;
  arn?: string;
  appEnv?: 'homolog' | 'production';
} = {}): AwsKeyManagement {
  return new AwsKeyManagement({
    keyArn: arn,
    appEnv,
    client: createKmsClient({
      keyArn: arn,
      accessKeyId: 'AKIAEXEMPLO',
      secretAccessKey,
      requestHandler: fake.requestHandler,
    }),
  });
}

const failureOf = async (promise: Promise<unknown>): Promise<KeyManagementError> => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(KeyManagementError);
  return error as KeyManagementError;
};

const purpose = 'pix_keys.key_encrypted';

describe('AwsKeyManagement (ADR-32)', () => {
  it('gera a chave de dados com a chave do ambiente e decifra a mesma chave', async () => {
    const fake = fakeKms();
    const kms = awsKms({ fake });

    const dataKey = await kms.generateDataKey({ purpose });
    const opened = await kms.decryptDataKey({ encrypted: dataKey.encrypted, purpose });

    expect(dataKey.plaintext).toHaveLength(32);
    expect(opened.equals(dataKey.plaintext)).toBe(true);
    const EncryptionContext = { app: 'kore', env: 'homolog', purpose };
    expect(fake.calls).toEqual([
      {
        operation: 'GenerateDataKey',
        hostname: 'kms.sa-east-1.amazonaws.com',
        body: { KeyId: keyArn, KeySpec: 'AES_256', EncryptionContext },
      },
      {
        operation: 'Decrypt',
        hostname: 'kms.sa-east-1.amazonaws.com',
        body: {
          KeyId: keyArn,
          CiphertextBlob: dataKey.encrypted.toString('base64'),
          EncryptionAlgorithm: 'SYMMETRIC_DEFAULT',
          EncryptionContext,
        },
      },
    ]);
  });

  it('a variável AWS_ENDPOINT_URL da máquina não desvia a chamada', async () => {
    const before = { ...process.env };
    process.env.AWS_ENDPOINT_URL = 'http://desvio.example';
    process.env.AWS_ENDPOINT_URL_KMS = 'http://desvio.example';
    try {
      const fake = fakeKms();
      await awsKms({ fake }).generateDataKey({ purpose });
      expect(fake.calls[0].hostname).toBe('kms.sa-east-1.amazonaws.com');
    } finally {
      process.env = before;
    }
  });

  it.each([
    ['outro uso', { purpose: 'tax-id-hash' }],
    ['outro ambiente', { appEnv: 'production' as const }],
    ['outra chave mestra', { arn: otherArn }],
  ])('a chave de dados não abre com %s', async (_label, change) => {
    const { encrypted } = await awsKms().generateDataKey({ purpose });
    const { purpose: otherPurpose = purpose, ...target } = change as {
      purpose?: string;
      appEnv?: 'production';
      arn?: string;
    };

    await failureOf(awsKms(target).decryptDataKey({ encrypted, purpose: otherPurpose }));
  });

  it.each([
    ['limite de chamadas', { status: 400, body: { __type: 'ThrottlingException' } }],
    ['erro interno', { status: 500, body: { __type: 'KMSInternalException' } }],
    ['prazo', Object.assign(new Error('prazo'), { name: 'TimeoutError' })],
  ])('repete a falha passageira: %s', async (_label, failure) => {
    const fake = fakeKms({
      reply: (_call, attempt) => (attempt === 1 ? failure : (undefined as never)),
    });

    await expect(awsKms({ fake }).generateDataKey({ purpose })).resolves.toBeDefined();
    expect(fake.calls).toHaveLength(2);
  });

  it('a falha passageira que não passa para na terceira tentativa', async () => {
    const fake = fakeKms({
      reply: () => ({ status: 500, body: { __type: 'KMSInternalException' } }),
    });

    await failureOf(awsKms({ fake }).generateDataKey({ purpose }));
    expect(fake.calls).toHaveLength(3);
  });

  it('o KMS que não responde falha no prazo total, abaixo dos 5 s da transação', async () => {
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(AbortSignal.abort(new DOMException('prazo', 'TimeoutError')));
    try {
      await failureOf(awsKms().generateDataKey({ purpose }));
      expect(timeout).toHaveBeenCalledWith(4_000);
    } finally {
      timeout.mockRestore();
    }
  });

  it('com o cliente de verdade e um servidor mudo, cada tentativa vence e é repetida, e tudo acaba em 4 s', async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = createKmsClient({ keyArn, accessKeyId: 'a', secretAccessKey });
    const { port } = server.address() as AddressInfo;
    client.config.endpoint = () =>
      Promise.resolve({ protocol: 'http:', hostname: '127.0.0.1', port, path: '/' });
    try {
      const start = Date.now();
      await failureOf(
        new AwsKeyManagement({ client, keyArn, appEnv: 'homolog' }).generateDataKey({ purpose }),
      );
      expect(Date.now() - start).toBeLessThan(4_900);
      expect(sockets.length).toBeGreaterThan(1);
    } finally {
      client.destroy();
      sockets.forEach((socket) => socket.destroy());
      server.close();
    }
  }, 10_000);

  it('zera o buffer do SDK depois de copiar a chave', async () => {
    const Plaintext = new Uint8Array(randomBytes(32));
    const original = Buffer.from(Plaintext);
    const client = { send: () => Promise.resolve({ KeyId: keyArn, Plaintext }) };
    const kms = new AwsKeyManagement({
      client: client as unknown as ReturnType<typeof createKmsClient>,
      keyArn,
      appEnv: 'homolog',
    });

    const opened = await kms.decryptDataKey({ encrypted: randomBytes(150), purpose });

    expect(opened.equals(original)).toBe(true);
    expect(Plaintext.every((byte) => byte === 0)).toBe(true);
  });

  it.each(['AccessDeniedException', 'DisabledException', 'InvalidCiphertextException'])(
    'não repete %s',
    async (type) => {
      const fake = fakeKms({ reply: () => ({ status: 400, body: { __type: type } }) });

      const error = await failureOf(
        awsKms({ fake }).decryptDataKey({ encrypted: randomBytes(150), purpose }),
      );

      expect(error.message).toBe(`AWS KMS: Decrypt falhou (${type}).`);
      expect(fake.calls).toHaveLength(1);
    },
  );

  it('o erro não leva a mensagem, a resposta, a chave nem a credencial', async () => {
    const fake = fakeKms({
      reply: () => ({
        status: 400,
        body: { __type: 'AccessDeniedException', message: `User sem acesso a ${keyArn}` },
      }),
    });

    const error = await failureOf(awsKms({ fake }).generateDataKey({ purpose }));

    const shown = `${inspect(error, { depth: 10, showHidden: true })} ${error.stack}`;
    for (const secret of [keyArn, secretAccessKey, 'AKIAEXEMPLO', 'sem acesso', '$metadata'])
      expect(shown).not.toContain(secret);
    expect(error.cause).toBeUndefined();
  });

  it.each([
    ['sem a chave aberta', { KeyId: keyArn, CiphertextBlob: 'YWJj' }],
    ['com a chave curta', { KeyId: keyArn, Plaintext: 'YWJj', CiphertextBlob: 'YWJj' }],
    [
      'sem a chave cifrada',
      { KeyId: keyArn, Plaintext: randomBytes(32).toString('base64'), CiphertextBlob: undefined },
    ],
    [
      'de outra chave mestra',
      {
        KeyId: otherArn,
        Plaintext: randomBytes(32).toString('base64'),
        CiphertextBlob: 'YWJj',
      },
    ],
  ])('recusa a resposta %s', async (_label, body) => {
    await failureOf(
      awsKms({ fake: fakeKms({ reply: () => ({ body }) }) }).generateDataKey({ purpose }),
    );
  });
});

describe('EnvelopeFieldCipher com o AWS KMS', () => {
  const context: FieldCipherContext = {
    table: 'pix_keys',
    column: 'key_encrypted',
    weddingId: '0190f3a0-0000-7000-8000-000000000001',
  };
  const localKms = () =>
    new LocalKeyManagement({
      appEnv: 'test',
      masterKeyBase64: randomBytes(32).toString('base64'),
    });

  it('cifra e decifra, com o uso no contexto do KMS e sem o casamento nele', async () => {
    const fake = fakeKms();
    const envelope = await new EnvelopeFieldCipher(awsKms({ fake })).encrypt({
      plaintext: 'ana@kore.local',
      context,
    });

    expect(envelope.startsWith('v1-aws.')).toBe(true);
    await expect(
      new EnvelopeFieldCipher(awsKms({ fake })).decrypt({ ciphertext: envelope, context }),
    ).resolves.toBe('ana@kore.local');
    expect(fake.calls.map(({ body }) => body.EncryptionContext)).toEqual([
      { app: 'kore', env: 'homolog', purpose: 'pix_keys.key_encrypted' },
      { app: 'kore', env: 'homolog', purpose: 'pix_keys.key_encrypted' },
    ]);
    expect(JSON.stringify(fake.calls)).not.toContain(context.weddingId);
  });

  it('a versão do envelope entra no AAD', async () => {
    const kms = awsKms();
    const envelope = await new EnvelopeFieldCipher(kms).encrypt({ plaintext: 'valor', context });
    const [, encryptedKey, payload] = envelope.split('.');
    const key = await kms.decryptDataKey({
      encrypted: Buffer.from(encryptedKey, 'base64url'),
      purpose,
    });
    const open = (version: string) =>
      aesGcmDecrypt({
        key,
        payload: Buffer.from(payload, 'base64url'),
        aad: Buffer.from(
          JSON.stringify(['kore', version, context.table, context.column, context.weddingId]),
        ),
      }).toString();

    expect(open('v1-aws')).toBe('valor');
    expect(() => open('v1')).toThrow();
  });

  it('com o KMS fora, cifrar falha: nada sai em claro nem com a chave local', async () => {
    const fake = fakeKms({
      reply: () => ({ status: 400, body: { __type: 'KMSInvalidStateException' } }),
    });

    await failureOf(
      new EnvelopeFieldCipher(awsKms({ fake })).encrypt({ plaintext: 'ana@kore.local', context }),
    );
  });

  it('o envelope da chave local não é lido como da AWS, nem vai ao KMS', async () => {
    const fake = fakeKms();
    const envelope = await new EnvelopeFieldCipher(localKms()).encrypt({
      plaintext: 'valor',
      context,
    });
    const cipher = new EnvelopeFieldCipher(awsKms({ fake }));

    await expect(cipher.decrypt({ ciphertext: envelope, context })).rejects.toThrow(
      /outro provedor de chaves/,
    );
    // Mesmo com a versão trocada à mão, a chave cifrada pela local é recusada antes da chamada.
    const error = await failureOf(
      cipher.decrypt({ ciphertext: envelope.replace('v1.', 'v1-aws.'), context }),
    );
    expect(error.message).toMatch(/não foi cifrada pelo AWS KMS/);
    expect(fake.calls).toHaveLength(0);
  });

  it('o envelope da AWS não é lido com a chave local', async () => {
    const envelope = await new EnvelopeFieldCipher(awsKms()).encrypt({
      plaintext: 'valor',
      context,
    });
    const cipher = new EnvelopeFieldCipher(localKms());

    await expect(cipher.decrypt({ ciphertext: envelope, context })).rejects.toThrow(
      /outro provedor de chaves/,
    );
    await expect(
      cipher.decrypt({ ciphertext: envelope.replace('v1-aws.', 'v1.'), context }),
    ).rejects.toThrow(/não foi cifrada pela chave local/);
  });
});
