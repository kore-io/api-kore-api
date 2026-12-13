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
  /**
   * Há quantos dias o pagamento foi confirmado. É também o dia em que o site foi
   * publicado; os meses vêm da data de saída do ar do casamento, como na cotação.
   */
  paidDaysAgo: number;
  method: 'pix' | 'card';
  installments: number;
  cardLast4: string | null;
  payerName: string;
  payerTaxId: string;
  /**
   * O que a comissão dele virou: ainda não liberada, liberada solta, no repasse
   * pedido, paga no repasse já feito, bloqueada por autoindicação (o pagador
   * tem o CPF da indicadora) ou bloqueada porque o casamento foi bloqueado
   * (decisão 444).
   */
  commission:
    | 'pending'
    | 'available'
    | 'in_open_payout'
    | 'in_paid_payout'
    | 'self_referral'
    | 'wedding_blocked';
}

export const SAMPLE_PAYMENTS: readonly SamplePayment[] = [
  {
    // Em 2x no cartão final 4821 (Dados de exemplo do Kore): as duas parcelas já entraram (a segunda
    // 64 dias depois de pagar), antes do repasse pago, que levou a comissão inteira (decisão 524).
    idempotencyKey: '0197c8a0-5eed-7000-8000-000000000001',
    weddingSlug: 'ana-e-marcos',
    paidDaysAgo: 110,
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
    method: 'pix',
    installments: 1,
    cardLast4: null,
    payerName: 'Paula Ferreira',
    payerTaxId: TEST_CPF.paula,
    // O casamento de Paula e Diego é o bloqueado de exemplo (sample-situations.ts).
    commission: 'wedding_blocked',
  },
  {
    idempotencyKey: '0197c8a0-5eed-7000-8000-000000000003',
    weddingSlug: 'sofia-e-matheus',
    paidDaysAgo: 40,
    method: 'card',
    installments: 6,
    cardLast4: '1032',
    payerName: 'Sofia Nogueira',
    payerTaxId: TEST_CPF.sofia,
    // Só a primeira das 6 parcelas entrou: a parte dela está no repasse pedido, e as outras aguardam.
    commission: 'in_open_payout',
  },
  {
    idempotencyKey: '0197c8a0-5eed-7000-8000-000000000004',
    weddingSlug: 'bianca-e-henrique',
    paidDaysAgo: 10,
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
  status: 'active' | 'canceled' | 'pending_activation';
  /** Há quantas horas a chave foi confirmada pelo link do e-mail. */
  confirmedHoursAgo: number;
}

export const SAMPLE_PIX_KEYS: readonly SamplePixKey[] = [
  {
    referrer: 'juliana',
    keyType: 'email',
    key: `juliana.prado@${SAMPLE_EMAIL_DOMAIN}`,
    status: 'active',
    confirmedHoursAgo: 120 * 24,
  },
  // Lucas: a chave ativa e três trocas confirmadas nas últimas 24 h, que valem 48 h
  // depois da confirmação (duas canceladas e uma em espera): o alerta pix_key_churn
  // (decisão 244(5)) e a "troca em carência" da tela Dados para receber.
  {
    referrer: 'lucas',
    keyType: 'email',
    key: `lucas.andrade@${SAMPLE_EMAIL_DOMAIN}`,
    status: 'active',
    confirmedHoursAgo: 60 * 24,
  },
  {
    referrer: 'lucas',
    keyType: 'random',
    key: '0f5c1a2e-3b4d-4e6f-8a9b-0c1d2e3f4a5b',
    status: 'canceled',
    confirmedHoursAgo: 20,
  },
  {
    referrer: 'lucas',
    keyType: 'random',
    key: '7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d',
    status: 'canceled',
    confirmedHoursAgo: 12,
  },
  {
    referrer: 'lucas',
    keyType: 'random',
    key: '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f',
    status: 'pending_activation',
    confirmedHoursAgo: 3,
  },
];

/** Os repasses de Juliana: um pago (o de Ana e Marcos) e um pedido (a 1ª parte do de Sofia e Matheus e o ajuste). */
export const SAMPLE_PAYOUTS = {
  paid: {
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000a1',
    externalRef: 'seed-payout-paid',
    requestedDaysAgo: 40,
    paidDaysAgo: 38,
  },
  requested: {
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000a2',
    externalRef: 'seed-payout-requested',
    requestedDaysAgo: 2,
  },
} as const;

/** O ajuste manual do Admin que entra no repasse pedido (Backoffice - cobrança). */
export const SAMPLE_ADJUSTMENT = {
  // Acima de R$ 500,00: só assim a API abre o alerta manual_adjustment (B10-7).
  amountCents: 60_000,
  note: 'Ajuste de exemplo: bônus da campanha de indicação.',
} as const;
