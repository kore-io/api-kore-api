/**
 * Os Dados de exemplo da cobrança e do repasse (DoD da F3, decisão 440(2)):
 * pagamento, comissão, repasse, chave Pix, CPF para receber e alerta de
 * Juliana Prado e de Lucas Andrade. Tudo inventado: os CPFs são os de teste
 * (dígitos verificadores válidos, de ninguém), a chave Pix é um e-mail do
 * domínio de exemplo e nada vai a um gateway nem a uma caixa de verdade.
 * As datas são relativas ao dia em que o seed grava, como a lixeira e o ciclo
 * de vida dos casamentos.
 */
import { SAMPLE_EMAIL_DOMAIN } from './sample-data';

/** CPFs de teste com os dois dígitos verificadores certos; não são de pessoa alguma. */
const TEST_CPF = {
  juliana: '73194620525',
  lucas: '28461739078',
  ana: '12345678909',
  paula: '39053344705',
  sofia: '86288366757',
  bianca: '16899535009',
} as const;

export interface SamplePayment {
  /** Chave natural: a Idempotency-Key do pagamento (única por casamento). */
  idempotencyKey: string;
  weddingSlug: string;
  /** Há quantos dias o pagamento foi confirmado. */
  paidDaysAgo: number;
  months: number;
  method: 'pix' | 'card';
  installments: number;
  cardLast4: string | null;
  payerName: string;
  payerTaxId: string;
  /**
   * O que a comissão dele virou: ainda não liberada, liberada solta, no repasse
   * pedido, paga no repasse já feito ou bloqueada por autoindicação (o pagador
   * tem o CPF da indicadora).
   */
  commission: 'pending' | 'available' | 'in_open_payout' | 'in_paid_payout' | 'self_referral';
}

export const SAMPLE_PAYMENTS: readonly SamplePayment[] = [
  {
    // R$ 337,10 em 2x no cartão final 4821 (Dados de exemplo do Kore): comissão de R$ 67,42, já recebida.
    idempotencyKey: '0197c8a0-5eed-7000-8000-000000000001',
    weddingSlug: 'ana-e-marcos',
    paidDaysAgo: 60,
    months: 7,
    method: 'card',
    installments: 2,
    cardLast4: '4821',
    payerName: 'Ana Beatriz Moreira',
    payerTaxId: TEST_CPF.ana,
    commission: 'in_paid_payout',
  },
  {
    idempotencyKey: '0197c8a0-5eed-7000-8000-000000000002',
    weddingSlug: 'paula-e-diego',
    paidDaysAgo: 45,
    months: 6,
    method: 'pix',
    installments: 1,
    cardLast4: null,
    payerName: 'Paula Ferreira',
    payerTaxId: TEST_CPF.paula,
    commission: 'available',
  },
  {
    idempotencyKey: '0197c8a0-5eed-7000-8000-000000000003',
    weddingSlug: 'sofia-e-matheus',
    paidDaysAgo: 40,
    months: 12,
    method: 'card',
    installments: 6,
    cardLast4: '1032',
    payerName: 'Sofia Nogueira',
    payerTaxId: TEST_CPF.sofia,
    commission: 'in_open_payout',
  },
  {
    idempotencyKey: '0197c8a0-5eed-7000-8000-000000000004',
    weddingSlug: 'bianca-e-henrique',
    paidDaysAgo: 10,
    months: 3,
    method: 'pix',
    installments: 1,
    cardLast4: null,
    payerName: 'Bianca Lopes',
    payerTaxId: TEST_CPF.bianca,
    commission: 'pending',
  },
  {
    idempotencyKey: '0197c8a0-5eed-7000-8000-000000000005',
    weddingSlug: 'natalia-e-vinicius',
    paidDaysAgo: 200,
    months: 3,
    method: 'card',
    installments: 1,
    cardLast4: '7750',
    // O CPF da própria indicadora: a comissão nasce bloqueada (Comissões RN03).
    payerName: 'Juliana Prado',
    payerTaxId: TEST_CPF.juliana,
    commission: 'self_referral',
  },
];

/** O CPF para receber (Repasse RN02) de quem tem chave Pix de exemplo. */
export const SAMPLE_PAYOUT_TAX_IDS = {
  juliana: { taxId: TEST_CPF.juliana },
  lucas: { taxId: TEST_CPF.lucas },
} as const;

export interface SamplePixKey {
  referrer: 'juliana' | 'lucas';
  keyType: 'email' | 'random';
  key: string;
  status: 'active' | 'replaced';
  /** Há quantos dias a chave foi confirmada. */
  confirmedDaysAgo: number;
}

export const SAMPLE_PIX_KEYS: readonly SamplePixKey[] = [
  {
    referrer: 'juliana',
    keyType: 'email',
    key: `juliana.prado@${SAMPLE_EMAIL_DOMAIN}`,
    status: 'active',
    confirmedDaysAgo: 120,
  },
  // Lucas trocou a chave três vezes em pouco tempo: o alerta pix_key_churn (decisão 244(5)).
  {
    referrer: 'lucas',
    keyType: 'random',
    key: '0f5c1a2e-3b4d-4e6f-8a9b-0c1d2e3f4a5b',
    status: 'replaced',
    confirmedDaysAgo: 9,
  },
  {
    referrer: 'lucas',
    keyType: 'random',
    key: '7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d',
    status: 'replaced',
    confirmedDaysAgo: 6,
  },
  {
    referrer: 'lucas',
    keyType: 'email',
    key: `lucas.andrade@${SAMPLE_EMAIL_DOMAIN}`,
    status: 'active',
    confirmedDaysAgo: 3,
  },
];

/** Os repasses de Juliana: um pago (o de Ana e Marcos) e um pedido (o de Sofia e Matheus e o ajuste). */
export const SAMPLE_PAYOUTS = {
  paid: {
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000a1',
    externalRef: 'seed-payout-paid',
    requestedDaysAgo: 28,
    paidDaysAgo: 26,
  },
  requested: {
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000a2',
    externalRef: 'seed-payout-requested',
    requestedDaysAgo: 2,
  },
} as const;

/** O ajuste manual do Admin que entra no repasse pedido (Backoffice - cobrança). */
export const SAMPLE_ADJUSTMENT = {
  amountCents: 1_500,
  note: 'Ajuste de exemplo: bônus da campanha de indicação.',
} as const;
