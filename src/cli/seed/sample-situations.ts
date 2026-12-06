/**
 * As situações de cobrança que o DoD da F3 com o front pediu e o seed não tinha
 * (decisão 444; `.prs/dod/f3-front-resumo.md`, "Lacunas de teste"): pagamento
 * dentro do prazo de desistir, extensão, reembolso pedido e concluído,
 * contestação, casamento bloqueado, cortesia, repasse retido e recusado, o
 * usuário de suporte e um alerta que ele vê. Tudo inventado e com datas
 * relativas ao dia em que o seed grava, como o resto da cobrança.
 */
/** CPFs de teste com os dois dígitos verificadores certos; não são de pessoa alguma. */
const TEST_CPF = {
  mariana: '39053344705',
  bruna: '11144477735',
  larissa: '52998224725',
  beatriz: '93541134780',
  gabriela: '07187329601',
} as const;

export type SituationCommission = 'held' | 'reversed' | null;

export interface SampleSituationPayment {
  /** Chave natural: a Idempotency-Key do pagamento (única por casamento). */
  idempotencyKey: string;
  weddingSlug: string;
  kind: 'publication' | 'extension';
  status: 'paid' | 'refund_requested' | 'refunded' | 'disputed';
  /** Há quantos dias foi confirmado. */
  paidDaysAgo: number;
  method: 'pix' | 'card';
  installments: number;
  cardLast4: string | null;
  payerName: string;
  payerTaxId: string;
  /** Só na extensão: os meses acrescentados à data de saída do ar. */
  extensionMonths?: number;
  /** Quem indica o casamento, quando ele tem indicador (a comissão sai dele). */
  referrer: 'juliana' | 'lucas' | null;
  commission: SituationCommission;
  refund?: { requestedDaysAgo: number; completedDaysAgo: number | null; reason: string };
  disputeOpenedDaysAgo?: number;
}

export const SAMPLE_SITUATION_PAYMENTS: readonly SampleSituationPayment[] = [
  {
    // Pago há 3 dias: dentro do prazo de desistir (7 dias; Pagamentos RN02).
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000b1',
    weddingSlug: 'mariana-e-lucas',
    kind: 'publication',
    status: 'paid',
    paidDaysAgo: 3,
    method: 'pix',
    installments: 1,
    cardLast4: null,
    payerName: 'Mariana Teixeira',
    payerTaxId: TEST_CPF.mariana,
    referrer: null,
    commission: null,
  },
  {
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000b2',
    weddingSlug: 'bruna-e-thiago',
    kind: 'publication',
    status: 'paid',
    paidDaysAgo: 50,
    method: 'card',
    installments: 3,
    cardLast4: '5512',
    payerName: 'Bruna Carvalho',
    payerTaxId: TEST_CPF.bruna,
    referrer: null,
    commission: null,
  },
  {
    // A extensão da Bruna, paga há 2 dias: a última, ainda desistível.
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000b3',
    weddingSlug: 'bruna-e-thiago',
    kind: 'extension',
    status: 'paid',
    paidDaysAgo: 2,
    method: 'pix',
    installments: 1,
    cardLast4: null,
    payerName: 'Bruna Carvalho',
    payerTaxId: TEST_CPF.bruna,
    extensionMonths: 3,
    referrer: null,
    commission: null,
  },
  {
    // Contestada no banco do cartão há 5 dias; o casamento tem o vendedor Lucas como indicador.
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000b4',
    weddingSlug: 'larissa-e-pedro',
    kind: 'publication',
    status: 'disputed',
    paidDaysAgo: 60,
    method: 'card',
    installments: 6,
    cardLast4: '9087',
    payerName: 'Larissa Barros',
    payerTaxId: TEST_CPF.larissa,
    referrer: 'lucas',
    commission: 'held',
    disputeOpenedDaysAgo: 5,
  },
  {
    // Reembolso concluído: o casamento voltou a rascunho e a comissão foi estornada.
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000b5',
    weddingSlug: 'beatriz-e-henrique',
    kind: 'publication',
    status: 'refunded',
    paidDaysAgo: 20,
    method: 'card',
    installments: 1,
    cardLast4: '3306',
    payerName: 'Beatriz Nunes',
    payerTaxId: TEST_CPF.beatriz,
    referrer: 'juliana',
    commission: 'reversed',
    refund: { requestedDaysAgo: 15, completedDaysAgo: 13, reason: 'Decidimos adiar o casamento.' },
  },
  {
    // Reembolso pedido ontem e ainda em andamento: a comissão fica retida.
    idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000b6',
    weddingSlug: 'gabriela-e-rafael',
    kind: 'publication',
    status: 'refund_requested',
    paidDaysAgo: 4,
    method: 'card',
    installments: 2,
    cardLast4: '4410',
    payerName: 'Gabriela Moura',
    payerTaxId: TEST_CPF.gabriela,
    referrer: 'juliana',
    commission: 'held',
    refund: { requestedDaysAgo: 1, completedDaysAgo: null, reason: 'Mudamos de ideia.' },
  },
];

/** O casamento bloqueado pelo Admin (Casamento bloqueado): a comissão dele vira blocked/wedding_blocked. */
export const SAMPLE_BLOCKED_WEDDING = {
  slug: 'paula-e-diego',
  blockedDaysAgo: 4,
  reason: 'Denúncia de uso indevido do site; casamento em análise.',
} as const;

/** A cortesia do Admin (Backoffice - cobrança): um mês a mais no casamento de Ana e Marcos. */
export const SAMPLE_COURTESY = {
  weddingSlug: 'ana-e-marcos',
  months: 1,
  reason: 'Cortesia de exemplo: o casal enfrentou um problema na publicação.',
  daysAgo: 6,
} as const;

/** O repasse de Lucas retido pela contestação da comissão de Larissa e Pedro (Repasse RN06). */
export const SAMPLE_HELD_PAYOUT = {
  idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000a3',
  externalRef: 'seed-payout-held',
} as const;

/** Um repasse de Juliana que o Admin recusou (Repasse RN05), com o motivo que ela lê. */
export const SAMPLE_REJECTED_PAYOUT = {
  idempotencyKey: '0197c8a0-5eed-7000-8000-0000000000a4',
  externalRef: 'seed-payout-rejected',
  // O pedido é de 20 dias atrás (ou do dia seguinte à liberação das comissões de Sofia e Matheus e de Paula e Diego, que
  // ele leva); a recusa, no dia seguinte, devolve a comissão ao saldo e ela vai no repasse aberto.
  requestedDaysAgo: 20,
  reason: 'A chave Pix informada não confere com o CPF cadastrado.',
} as const;

/**
 * O alerta que o suporte vê (os de dinheiro são só do Admin): o abuso de login, com as 11
 * falhas que a regra exige (acima de 10 em 60 minutos; decisão 441(2)). O entityId é um hash
 * fixo de exemplo, como o HMAC do e-mail na regra real, e as falhas gravam o mesmo entityId
 * no log (o "Abrir no log" do alerta as acha).
 */
export const SAMPLE_SUPPORT_ALERT = {
  entityType: 'login_email',
  entityId: 'f071fce8816b3623594df7fb895867991605f1b77974af080f2d0368894c120a',
  failures: 11,
  data: { emailMasked: 'ca***@exemplo.kore.local', failures: 11, windowMinutes: 60 },
} as const;
