import { EnvelopeFieldCipher } from '@/shared/crypto/infrastructure/envelope-field-cipher';
import {
  HmacPixKeyHasher,
  HmacTaxIdHasher,
} from '@/shared/crypto/infrastructure/hmac-tax-id-hasher';
import { LocalKeyManagement } from '@/shared/crypto/infrastructure/local-key-management';
import { LOCAL_KEY_ENVS, type AppEnv } from '@/shared/config/env.schema';
import type { FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import type { PixKeyHasher } from '@/shared/crypto/application/pix-key-hasher.port';
import type { TaxIdHasher } from '@/shared/crypto/application/tax-id-hasher.port';

/** O que o seed usa para cifrar o CPF e a chave Pix de exemplo e tirar o HMAC deles. */
export interface SeedCrypto {
  cipher: FieldCipher;
  taxIdHasher: TaxIdHasher;
  pixKeyHasher: PixKeyHasher;
}

/**
 * Monta o cifrador e os HMACs do seed a partir do ambiente, com as mesmas
 * peças do CryptoModule (KMS local e a chave do HMAC cifrada por ele): o CPF e
 * a chave de exemplo se leem e se comparam como os de verdade. Fora de local e
 * test não há KMS local (decisão 97, item 4), e o seed não usa o AWS KMS: devolve
 * nulo, e o seed pula a cobrança e o repasse de exemplo (Deploy & Infra).
 */
export async function seedCryptoFromEnv({
  env,
}: {
  env: NodeJS.ProcessEnv;
}): Promise<SeedCrypto | null> {
  if (!LOCAL_KEY_ENVS.includes((env.APP_ENV ?? '') as AppEnv)) return null;
  const encryptedHashKey = env.TAX_ID_HASH_KEY_ENCRYPTED;
  if (env.KMS_PROVIDER !== 'local' || !env.KMS_LOCAL_MASTER_KEY || !encryptedHashKey)
    throw new Error('Faltam KMS_PROVIDER=local, KMS_LOCAL_MASTER_KEY e TAX_ID_HASH_KEY_ENCRYPTED.');
  const kms = new LocalKeyManagement({
    appEnv: (env.APP_ENV ?? '') as AppEnv,
    masterKeyBase64: env.KMS_LOCAL_MASTER_KEY,
  });
  const hashKey = await kms.decryptDataKey({ encrypted: Buffer.from(encryptedHashKey, 'base64') });
  return {
    cipher: new EnvelopeFieldCipher(kms),
    taxIdHasher: new HmacTaxIdHasher(hashKey),
    pixKeyHasher: new HmacPixKeyHasher(hashKey),
  };
}
