import {
  DecryptCommand,
  GenerateDataKeyCommand,
  KMSClient,
  type KMSClientConfig,
} from '@aws-sdk/client-kms';
import type { OnModuleDestroy } from '@nestjs/common';
import {
  awsKmsKeyRegion,
  LOCAL_ENCRYPTED_KEY_BYTES,
  type AppEnv,
} from '@/shared/config/env.schema';
import type { DataKey, KeyManagement } from '@/shared/crypto/application/key-management.port';

const DATA_KEY_BYTES = 32;
const CONNECTION_TIMEOUT_MS = 1_000;
const ATTEMPT_TIMEOUT_MS = 1_500;
const MAX_ATTEMPTS = 3;
// Abaixo dos 5 s da transação do Prisma: há cifra e decifra dentro dela.
const TOTAL_TIMEOUT_MS = 4_000;

/**
 * Falha do serviço de chaves. Leva só a operação e o tipo do erro: a mensagem
 * do SDK traz o ARN da chave e do usuário, e o objeto do erro, a resposta. Por
 * isso também não há `cause`.
 */
export class KeyManagementError extends Error {
  override readonly name = 'KeyManagementError';

  constructor({ operation, reason }: { operation: string; reason: string }) {
    super(`AWS KMS: ${operation} falhou (${reason}).`);
  }
}

/**
 * O cliente do SDK. A região sai do ARN, e o endereço e a credencial são
 * explícitos: variável (AWS_ENDPOINT_URL) ou arquivo da máquina não desviam a
 * chamada. A repetição padrão do SDK só repete falha passageira (rede, prazo,
 * limite de chamadas, 5xx), e as duas operações podem ser repetidas: nenhuma
 * muda estado no KMS. Acesso negado e chave desativada falham na primeira.
 */
export function createKmsClient({
  keyArn,
  accessKeyId,
  secretAccessKey,
  requestHandler,
}: {
  keyArn: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Só dos testes: responde no lugar da rede. */
  requestHandler?: KMSClientConfig['requestHandler'];
}): KMSClient {
  const region = awsKmsKeyRegion({ keyArn });
  return new KMSClient({
    region,
    endpoint: `https://kms.${region}.amazonaws.com`,
    credentials: { accessKeyId, secretAccessKey },
    retryMode: 'standard',
    maxAttempts: MAX_ATTEMPTS,
    requestHandler: requestHandler ?? {
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      requestTimeout: ATTEMPT_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  });
}

/**
 * Adaptador do AWS KMS (ADR-32): a chave mestra nunca sai da AWS. Qualquer
 * falha vira KeyManagementError; não há caminho que devolva dado em claro nem
 * que use a chave local.
 */
export class AwsKeyManagement implements KeyManagement, OnModuleDestroy {
  readonly provider = 'aws';
  private readonly client: KMSClient;
  private readonly keyArn: string;
  private readonly appEnv: AppEnv;

  constructor({ client, keyArn, appEnv }: { client: KMSClient; keyArn: string; appEnv: AppEnv }) {
    this.client = client;
    this.keyArn = keyArn;
    this.appEnv = appEnv;
  }

  async generateDataKey({ purpose }: { purpose: string }): Promise<DataKey> {
    const operation = 'GenerateDataKey';
    const output = await this.call({
      operation,
      send: (abortSignal) =>
        this.client.send(
          new GenerateDataKeyCommand({
            KeyId: this.keyArn,
            KeySpec: 'AES_256',
            EncryptionContext: this.encryptionContext({ purpose }),
          }),
          { abortSignal },
        ),
    });
    const plaintext = this.openKey({ operation, output });
    if (!output.CiphertextBlob?.length) {
      plaintext.fill(0);
      throw new KeyManagementError({ operation, reason: 'resposta sem a chave cifrada' });
    }
    return { plaintext, encrypted: Buffer.from(output.CiphertextBlob) };
  }

  async decryptDataKey({
    encrypted,
    purpose,
  }: {
    encrypted: Buffer;
    purpose: string;
  }): Promise<Buffer> {
    const operation = 'Decrypt';
    if (encrypted.length <= LOCAL_ENCRYPTED_KEY_BYTES) {
      throw new KeyManagementError({ operation, reason: 'a chave não foi cifrada pelo AWS KMS' });
    }
    const output = await this.call({
      operation,
      send: (abortSignal) =>
        this.client.send(
          new DecryptCommand({
            // Com o KeyId, o KMS recusa o que outra chave cifrou.
            KeyId: this.keyArn,
            CiphertextBlob: encrypted,
            EncryptionAlgorithm: 'SYMMETRIC_DEFAULT',
            EncryptionContext: this.encryptionContext({ purpose }),
          }),
          { abortSignal },
        ),
    });
    return this.openKey({ operation, output });
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }

  /** Autenticado pelo KMS e visível no CloudTrail: a chave de um uso ou ambiente não abre em outro. */
  private encryptionContext({ purpose }: { purpose: string }): Record<string, string> {
    return { app: 'kore', env: this.appEnv, purpose };
  }

  private async call<T>({
    operation,
    send,
  }: {
    operation: string;
    send: (abortSignal: AbortSignal) => Promise<T>;
  }): Promise<T> {
    try {
      return await send(AbortSignal.timeout(TOTAL_TIMEOUT_MS));
    } catch (error) {
      throw new KeyManagementError({ operation, reason: errorType(error) });
    }
  }

  /** Confere a resposta, copia a chave e zera o buffer do SDK. */
  private openKey({
    operation,
    output,
  }: {
    operation: string;
    output: { KeyId?: string; Plaintext?: Uint8Array };
  }): Buffer {
    const plaintext = Buffer.from(output.Plaintext ?? []);
    output.Plaintext?.fill(0);
    if (output.KeyId === this.keyArn && plaintext.length === DATA_KEY_BYTES) return plaintext;
    plaintext.fill(0);
    throw new KeyManagementError({ operation, reason: 'resposta inesperada' });
  }
}

/** Só o nome da classe do erro (AccessDeniedException, TimeoutError), nunca a mensagem. */
function errorType(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return /^[A-Za-z]{1,60}$/.test(name) ? name : 'erro desconhecido';
}
