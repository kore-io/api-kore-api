export interface DataKey {
  /** Chave de dados aberta: fica só em memória. */
  plaintext: Buffer;
  /** A mesma chave cifrada pela chave mestra: é o que vai para o banco. */
  encrypted: Buffer;
}

export type KeyManagementProvider = 'local' | 'aws';

/** Para que serve a chave do HMAC do CPF, do CNPJ e da chave Pix (TAX_ID_HASH_KEY_ENCRYPTED). */
export const TAX_ID_HASH_KEY_PURPOSE = 'tax-id-hash';

/**
 * Porta do serviço de chaves (criptografia de envelope). A chave mestra nunca
 * sai do serviço: ele só gera chaves de dados e as decifra. O `purpose` diz para
 * que serve a chave e não é segredo (no AWS KMS, entra no contexto de
 * criptografia e aparece no CloudTrail): nunca leva dado pessoal.
 */
export interface KeyManagement {
  /** Quem cifrou a chave: vai marcado no envelope, para um não ler o do outro. */
  readonly provider: KeyManagementProvider;
  generateDataKey({ purpose }: { purpose: string }): Promise<DataKey>;
  decryptDataKey({ encrypted, purpose }: { encrypted: Buffer; purpose: string }): Promise<Buffer>;
}

export const KEY_MANAGEMENT = Symbol('KeyManagement');
