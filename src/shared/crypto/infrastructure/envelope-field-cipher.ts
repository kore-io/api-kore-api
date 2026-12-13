import { Inject, Injectable } from '@nestjs/common';
import { FieldCipher, FieldCipherContext } from '@/shared/crypto/application/field-cipher.port';
import {
  KEY_MANAGEMENT,
  type KeyManagement,
  type KeyManagementProvider,
} from '@/shared/crypto/application/key-management.port';
import { aesGcmDecrypt, aesGcmEncrypt } from './aes-gcm';
import { DataKeyCache } from './data-key-cache';

// A versão diz quem cifrou a chave de dados: um provedor nunca tenta abrir o
// envelope do outro.
const FORMAT_VERSION: Record<KeyManagementProvider, string> = { local: 'v1', aws: 'v1-aws' };
const DATA_KEY_CACHE_TTL_MS = 5 * 60 * 1000;
const DATA_KEY_CACHE_MAX_ENTRIES = 1_000;

/**
 * Criptografia de envelope (ADR da chave Pix e do CPF-CNPJ): cada valor é
 * cifrado com uma chave de dados nova; a chave de dados vai junto, cifrada pela
 * chave mestra. Formato: <versão>.<chave de dados cifrada>.<iv|tag|texto cifrado>,
 * em base64url. A versão e o contexto (tabela, coluna, casamento) são o AAD
 * do GCM.
 */
@Injectable()
export class EnvelopeFieldCipher implements FieldCipher {
  private readonly dataKeys = new DataKeyCache({
    ttlMs: DATA_KEY_CACHE_TTL_MS,
    maxEntries: DATA_KEY_CACHE_MAX_ENTRIES,
  });

  private readonly version: string;

  constructor(@Inject(KEY_MANAGEMENT) private readonly kms: KeyManagement) {
    this.version = FORMAT_VERSION[kms.provider];
  }

  async encrypt({
    plaintext,
    context,
  }: {
    plaintext: string;
    context: FieldCipherContext;
  }): Promise<string> {
    const dataKey = await this.kms.generateDataKey({ purpose: purposeOf({ context }) });
    const payload = aesGcmEncrypt({
      key: dataKey.plaintext,
      plaintext: Buffer.from(plaintext),
      aad: toAad({ version: this.version, context }),
    });
    dataKey.plaintext.fill(0);
    return [
      this.version,
      dataKey.encrypted.toString('base64url'),
      payload.toString('base64url'),
    ].join('.');
  }

  async decrypt({
    ciphertext,
    context,
  }: {
    ciphertext: string;
    context: FieldCipherContext;
  }): Promise<string> {
    const [version, encryptedKey, payload, ...rest] = ciphertext.split('.');
    if (version !== this.version && Object.values(FORMAT_VERSION).includes(version)) {
      throw new Error('Envelope cifrado por outro provedor de chaves (KMS_PROVIDER).');
    }
    if (version !== this.version || !encryptedKey || !payload || rest.length > 0) {
      throw new Error('Envelope em formato desconhecido.');
    }
    const key = await this.dataKey({ encryptedKey, context });
    try {
      return aesGcmDecrypt({
        key,
        payload: Buffer.from(payload, 'base64url'),
        aad: toAad({ version, context }),
      }).toString();
    } finally {
      // A chave aberta deste decrypt é uma cópia: zera ao terminar.
      key.fill(0);
    }
  }

  private async dataKey({
    encryptedKey,
    context,
  }: {
    encryptedKey: string;
    context: FieldCipherContext;
  }): Promise<Buffer> {
    const cached = this.dataKeys.get({ id: encryptedKey });
    if (cached) return cached;

    const key = await this.kms.decryptDataKey({
      encrypted: Buffer.from(encryptedKey, 'base64url'),
      purpose: purposeOf({ context }),
    });
    this.dataKeys.set({ id: encryptedKey, key });
    return key;
  }
}

/** Sem o casamento: o uso da chave aparece no CloudTrail; o casamento fica só no AAD. */
function purposeOf({ context }: { context: FieldCipherContext }): string {
  return `${context.table}.${context.column}`;
}

// Serialização sem ambiguidade (lista JSON), com prefixo de versão do formato.
function toAad({ version, context }: { version: string; context: FieldCipherContext }): Buffer {
  return Buffer.from(
    JSON.stringify(['kore', version, context.table, context.column, context.weddingId ?? null]),
  );
}
