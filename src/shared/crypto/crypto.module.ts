import { Global, Module } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { FIELD_CIPHER } from './application/field-cipher.port';
import {
  KEY_MANAGEMENT,
  type KeyManagement,
  TAX_ID_HASH_KEY_PURPOSE,
} from './application/key-management.port';
import { TAX_ID_HASHER, type TaxIdHasher } from './application/tax-id-hasher.port';
import { PIX_KEY_HASHER, type PixKeyHasher } from './application/pix-key-hasher.port';
import { HmacPixKeyHasher, HmacTaxIdHasher } from './infrastructure/hmac-tax-id-hasher';
import { AwsKeyManagement, createKmsClient } from './infrastructure/aws-key-management';
import { EnvelopeFieldCipher } from './infrastructure/envelope-field-cipher';
import { LocalKeyManagement } from './infrastructure/local-key-management';

@Global()
@Module({
  providers: [
    {
      provide: KEY_MANAGEMENT,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService): KeyManagement => {
        const appEnv = config.get({ key: 'APP_ENV' });
        if (config.get({ key: 'KMS_PROVIDER' }) === 'local')
          return new LocalKeyManagement({
            appEnv,
            masterKeyBase64: config.get({ key: 'KMS_LOCAL_MASTER_KEY' }) ?? '',
          });
        // O schema já exigiu as três com KMS_PROVIDER=aws.
        const keyArn = config.get({ key: 'KMS_KEY_ARN' }) ?? '';
        return new AwsKeyManagement({
          appEnv,
          keyArn,
          client: createKmsClient({
            keyArn,
            accessKeyId: config.get({ key: 'AWS_ACCESS_KEY_ID' }) ?? '',
            secretAccessKey: config.get({ key: 'AWS_SECRET_ACCESS_KEY' }) ?? '',
          }),
        });
      },
    },
    { provide: FIELD_CIPHER, useClass: EnvelopeFieldCipher },
    {
      // A chave do HMAC do CPF e do CNPJ chega cifrada pelo KMS e é decifrada
      // uma vez, na subida (Publicar e pagar RN02; B2-12).
      provide: TAX_ID_HASHER,
      inject: [AppConfigService, KEY_MANAGEMENT],
      useFactory: async (config: AppConfigService, kms: KeyManagement): Promise<TaxIdHasher> =>
        new HmacTaxIdHasher(
          await kms.decryptDataKey({
            encrypted: Buffer.from(config.get({ key: 'TAX_ID_HASH_KEY_ENCRYPTED' }), 'base64'),
            purpose: TAX_ID_HASH_KEY_PURPOSE,
          }),
        ),
    },
    {
      // A mesma chave de dados, com outro prefixo de domínio (Repasse RN03).
      provide: PIX_KEY_HASHER,
      inject: [AppConfigService, KEY_MANAGEMENT],
      useFactory: async (config: AppConfigService, kms: KeyManagement): Promise<PixKeyHasher> =>
        new HmacPixKeyHasher(
          await kms.decryptDataKey({
            encrypted: Buffer.from(config.get({ key: 'TAX_ID_HASH_KEY_ENCRYPTED' }), 'base64'),
            purpose: TAX_ID_HASH_KEY_PURPOSE,
          }),
        ),
    },
  ],
  exports: [FIELD_CIPHER, TAX_ID_HASHER, PIX_KEY_HASHER],
})
export class CryptoModule {}
