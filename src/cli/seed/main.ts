import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';
import { BACKOFFICE_DB_ROLE } from '@/shared/database/backoffice-prisma.service';
import { LOCAL_KEY_ENVS, type AppEnv } from '@/shared/config/env.schema';
import { EnvelopeFieldCipher } from '@/shared/crypto/infrastructure/envelope-field-cipher';
import { HmacPixKeyHasher } from '@/shared/crypto/infrastructure/hmac-tax-id-hasher';
import { LocalKeyManagement } from '@/shared/crypto/infrastructure/local-key-management';
import { assertSeedAllowed, seedSampleData, type SeedPixKeyTools } from './seed-sample-data';

/**
 * A cifra e o hash da chave Pix de exemplo, com o KMS local (só em local e test;
 * em homologação a chave mestra é do KMS da nuvem, que o seed não alcança): sem
 * eles, o seed grava os presentes e avisa que a chave ficou de fora.
 */
async function pixKeyTools({ appEnv }: { appEnv: string }): Promise<SeedPixKeyTools | null> {
  const master = process.env.KMS_LOCAL_MASTER_KEY;
  const hashKey = process.env.TAX_ID_HASH_KEY_ENCRYPTED;
  if (!LOCAL_KEY_ENVS.includes(appEnv as AppEnv) || !master || !hashKey) return null;
  const kms = new LocalKeyManagement({ appEnv: appEnv as AppEnv, masterKeyBase64: master });
  const cipher = new EnvelopeFieldCipher(kms);
  const hasher = new HmacPixKeyHasher(
    await kms.decryptDataKey({ encrypted: Buffer.from(hashKey, 'base64') }),
  );
  return {
    encrypt: ({ plaintext, weddingId }) =>
      cipher.encrypt({
        plaintext,
        context: { table: 'pix_keys', column: 'key_encrypted', weddingId },
      }),
    hash: ({ type, key }) => hasher.digest({ type, key }),
  };
}

/**
 * pnpm db:seed: grava os Dados de exemplo do Kore da Fase 0 (decisão 181) pela
 * conexão do backoffice (BYPASSRLS). Roda em local, test e homologação; recusa
 * produção. Imprime os links dos convites para o E2E do app.
 */
async function main(): Promise<void> {
  const appEnv = process.env.APP_ENV ?? '';
  assertSeedAllowed({ appEnv });
  const connectionString = process.env.DATABASE_BACKOFFICE_URL;
  const appUrl = process.env.APP_URL;
  if (!connectionString || !appUrl) throw new Error('Faltam DATABASE_BACKOFFICE_URL e APP_URL.');
  // Como a BackofficePrismaService: o BYPASSRLS não é herdado pela participação no papel.
  const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString, options: `-c role=${BACKOFFICE_DB_ROLE}` }),
  });
  try {
    const tools = await pixKeyTools({ appEnv });
    if (!tools)
      console.warn(
        'Sem o KMS local (APP_ENV local ou test): a chave Pix de exemplo não é gravada.',
      );
    const invitations = await seedSampleData({
      db,
      appEnv,
      appUrl,
      termsVersion: process.env.TERMS_VERSION ?? '2026-09',
      now: new Date(),
      pixKeyTools: tools,
    });
    console.log('Dados de exemplo gravados. Convites de acesso pendentes:');
    for (const { key, url } of invitations) console.log(`- ${key}: ${url}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
