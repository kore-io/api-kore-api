import { Inject, Injectable } from '@nestjs/common';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { PIX_KEY_HASHER, type PixKeyHasher } from '@/shared/crypto/application/pix-key-hasher.port';
import { TAX_ID_HASHER, type TaxIdHasher } from '@/shared/crypto/application/tax-id-hasher.port';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { maskPixKey, normalizePixKey, type PixKeyType } from '@/shared/kernel/pix/pix-key';
import { normalizeTaxId } from '@/shared/kernel/pix/tax-id';
import {
  ChecksFailedError,
  ChecksRequiredError,
} from '@/modules/backoffice/domain/backoffice.errors';
import {
  ClosingPayoutOpenError,
  NotClosingError,
  ReferrerNotFoundError,
} from '@/modules/backoffice/domain/referrer-admin';
import { CLOSING_PIX_KEY_STORE, type ClosingPixKeyStore } from './ports/closing-pix-key.store.port';

const PIX_KEY_CONTEXT = { table: 'referrer_pix_keys', column: 'key_encrypted' };

/** Uma chave que o DTO já validou; aqui, de novo, por segurança. */
export class InvalidClosingPixKeyError extends Error {
  override name = 'InvalidClosingPixKeyError';
}

/**
 * O Admin cadastra a chave do saldo guardado (Conta RN15; 484(4); contrato 484 v2 g):
 * só para quem saiu e ainda tem o que receber. Confere o CPF ou CNPJ informado com o do
 * cadastro pelo `TaxIdHasher`, e a chave vale já, sem a troca de 48 h: quem a cadastra é o
 * Admin, depois de falar com a pessoa. A que valia fica substituída. Com repasse aberto, não
 * (o repasse já aponta para uma chave). A rotina cria o repasse na rodada seguinte.
 */
@Injectable()
export class SetClosingPixKey {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(CLOSING_PIX_KEY_STORE) private readonly store: ClosingPixKeyStore,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
    @Inject(TAX_ID_HASHER) private readonly taxIdHasher: TaxIdHasher,
    @Inject(PIX_KEY_HASHER) private readonly pixKeyHasher: PixKeyHasher,
  ) {}

  async execute({
    adminUserId,
    referrerId,
    keyType,
    key,
    taxId,
    reason,
    now,
  }: {
    adminUserId: string;
    referrerId: string;
    keyType: PixKeyType;
    key: string;
    taxId: string;
    reason: string;
    now: Date;
  }): Promise<{ pixKeyMasked: string }> {
    const normalized = normalizePixKey({ type: keyType, value: key });
    if (!normalized) throw new InvalidClosingPixKeyError();
    const encrypted = await this.cipher.encrypt({
      plaintext: normalized,
      context: PIX_KEY_CONTEXT,
    });
    const masked = maskPixKey({ type: keyType, value: normalized });
    // A conferência errada fica no log: o erro sai depois do commit, para não desfazê-lo.
    const checked = await this.transaction.run(async () => {
      const referrer = await this.store.lock({ referrerId });
      if (!referrer) throw new ReferrerNotFoundError();
      const closing = await this.store.state({ referrerId, now });
      if (referrer.openPayout) throw new ClosingPayoutOpenError();
      if (['not_closing', 'empty', 'paid'].includes(closing.state)) throw new NotClosingError();
      if (!referrer.taxIdType || !referrer.taxIdHash) throw new ChecksRequiredError();
      const number = normalizeTaxId({ type: referrer.taxIdType, value: taxId });
      if (!number || this.taxIdHasher.digest({ taxId: number }).hash !== referrer.taxIdHash) {
        await this.store.logChecksFailed({ referrerId, adminUserId, now });
        return 'checks_failed' as const;
      }
      await this.store.setKey({
        referrerId,
        keyType,
        encrypted,
        hash: this.pixKeyHasher.digest({ type: keyType, key: normalized }),
        masked,
        adminUserId,
        reason,
        now,
      });
      return 'ok' as const;
    });
    if (checked === 'checks_failed') throw new ChecksFailedError();
    return { pixKeyMasked: masked };
  }
}
