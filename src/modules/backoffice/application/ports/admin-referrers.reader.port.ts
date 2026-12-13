import type { CommissionPartsSummary } from '@/modules/billing/domain/payouts/commission-parts';
import type { DataSubjectState } from '@/modules/backoffice/domain/data-subject-request';
import type { StaffRole } from '@/modules/backoffice/domain/staff';
import type { AdminWeddingRow, Page } from './admin-weddings.reader.port';

/** Só a cerimonialista no lançamento: o vendedor fica fora (decisão 230, D17). */
export const ADMIN_REFERRER_KINDS = ['planner'] as const;
export type AdminReferrerKind = (typeof ADMIN_REFERRER_KINDS)[number];

export const ADMIN_REFERRER_STATUSES = ['active', 'blocked', 'inactive'] as const;
export type AdminReferrerStatus = (typeof ADMIN_REFERRER_STATUSES)[number];

/** Os saldos (Comissões do indicador RN02 e RN07), em centavos, somados no Postgres (G8). */
export interface AdminReferrerBalances {
  /** Comissão disponível: available fora de repasse, mais os ajustes sem repasse. */
  availableCents: number;
  /** Aguardando liberação. */
  pendingCents: number;
  /** Já recebido. */
  receivedCents: number;
  /**
   * "(R$ 158,04 em repasse)": o que está num repasse ainda não pago. Só para o
   * Admin (decisões 69 e 423(1)).
   */
  inPayoutCents?: number;
}

/** Uma linha da lista de Cerimonialistas (Backoffice - cobrança RN08; Penpot 11). */
export interface AdminReferrerRow {
  id: string;
  kind: AdminReferrerKind;
  /** O nome da pessoa ("Juliana Prado"). */
  name: string;
  /** O nome da assinatura e do destaque da indicação. */
  creditName: string | null;
  /** Nulo na conta excluída (Conta RN11 e C15). */
  email: string | null;
  accountDeleted: boolean;
  cities: string[];
  status: AdminReferrerStatus;
  /** Casais trazidos: os casamentos com ela de indicadora, sem a lápide. */
  couplesCount: number;
  balances: AdminReferrerBalances;
  /**
   * A tag "Repasse pedido": um repasse solicitado (`requested`); o retido fica
   * só na fila de Repasses (decisão 273(2)). Só para o Admin (decisão 69).
   */
  payoutRequested?: boolean;
}

export interface AdminReferrerListQuery {
  kind: AdminReferrerKind;
  status?: AdminReferrerStatus;
  hasPayout?: boolean;
  city?: string;
  /** Um trecho do nome ou do e-mail (decisão 388). */
  q?: string;
  page: number;
}

/** O repasse de encerramento de quem saiu (Conta RN15; contrato 484 v2 g). */
export interface AdminReferrerClosing {
  /** `waiting_installments`: só faltam parcelas do cartão, sem ou depois do primeiro repasse (524(4)). */
  state:
    'waiting_commissions' | 'waiting_installments' | 'checking' | 'no_pix_key' | 'created' | 'paid';
  /** Só em `checking`: por que a rotina não criou o repasse. */
  reason: 'open_payout' | 'recent_pix_key' | 'rejected_payout' | null;
  balanceCents: number;
  /** Já houve repasse de encerramento pago (524(4)). */
  firstPayoutPaid: boolean;
  /** Só em `waiting_installments`: a previsão da última parcela; nula com parcela atrasada. */
  expectedDate: Date | null;
  since: Date;
  /** Parado há 30 dias (L3): desde quando; nulo antes disso. */
  stalledSince: Date | null;
}

/** As conferências do encerramento que ainda não têm repasse para listar (aba Repasses). */
export interface AdminClosingCheck {
  referrerId: string;
  /** Nulo na conta excluída (a lápide apaga o nome). */
  name: string | null;
  state: 'checking' | 'no_pix_key';
  reason: 'open_payout' | 'recent_pix_key' | 'rejected_payout' | null;
  balanceCents: number;
  since: Date;
}

/** O cabeçalho do detalhe, igual em todas as abas. */
export interface AdminReferrerProfile extends AdminReferrerRow {
  userId: string;
  /** O estado do pedido de exclusão da conta, sem os dados do pedido (Conta RN19); nulo sem pedido. */
  deletionState: DataSubjectState | null;
  /** O Dialog da troca do e-mail pela pessoa indicadora (Conta RN07). */
  accessEmailChange: {
    /** Falso sem CPF ou CNPJ cadastrado: não há o que conferir. */
    taxIdCheck: boolean;
    lockedUntil: Date | null;
    adminOnlyUntil: Date | null;
  };
  createdAt: Date;
  /** O percentual em leitura ("20% · padrão das Configurações"; decisão 75). */
  ratePercent: number;
  taxIdType: 'cpf' | 'cnpj' | null;
  /** Cifrado; o caso de uso devolve só a máscara. */
  taxIdEncrypted: string | null;
  /** A chave Pix vigente, mascarada; só para o Admin (decisão 69). */
  pixKeyMasked?: string | null;
  /** O encerramento de quem saiu; nulo se a conta não está em encerramento. Só para o Admin. */
  closing?: AdminReferrerClosing | null;
  block: {
    blockedAt: Date;
    blockedBy: { userId: string; name: string | null } | null;
    /** Do log `referrer.blocked`. */
    reason: string | null;
  } | null;
}

/** Uma linha do extrato (aba Comissões): a comissão de um pagamento ou um ajuste. */
export type AdminReferrerStatementEntry =
  | {
      kind: 'commission';
      id: string;
      createdAt: Date;
      /** Nulo com o casamento apagado (o link não abre). */
      weddingId: string | null;
      /** "Ana & Marcos"; nulo com o casamento apagado ou sem os nomes. */
      coupleNames: string | null;
      paymentKind: 'publication' | 'extension';
      /** Os meses que o pagamento cobre ("Extensão (3 meses)"; decisão 423(2)). */
      monthsCovered: number;
      paymentId: string;
      /** "P-0431". */
      paymentCode: string;
      /** O casamento está bloqueado agora, para o aviso do Dialog (decisão 423(12)). */
      weddingBlocked: boolean;
      baseAmountCents: number;
      ratePercent: number;
      amountCents: number;
      status: 'pending' | 'available' | 'paid' | 'reversed' | 'blocked' | 'held';
      blockReason: 'self_referral' | 'referrer_blocked' | 'admin' | 'wedding_blocked' | null;
      parts: CommissionPartsSummary;
      availableAt: Date;
      paidAt: Date | null;
      payoutId: string | null;
    }
  | {
      kind: 'adjustment';
      id: string;
      createdAt: Date;
      /** O "Ajuste manual" é o `manual`; os outros vêm do estorno ou da contestação da comissão paga. */
      reason: 'refund' | 'chargeback' | 'manual';
      amountCents: number;
      note: string | null;
      commissionId: string | null;
      payoutId: string | null;
      createdBy: { userId: string; name: string | null } | null;
    };

/** Um repasse da cerimonialista (aba Repasses; só Admin). */
export interface AdminReferrerPayout {
  id: string;
  status: 'requested' | 'held' | 'processing' | 'paid' | 'rejected';
  holdReason: string | null;
  /** O repasse de encerramento da conta excluída (Conta RN15; decisão 496(4)). */
  closing: boolean;
  amountCents: number;
  pixKeyMasked: string;
  /** Nulo até o Pix de saída do Asaas (decisão 424(1)). */
  receiptUrl: string | null;
  requestedAt: Date;
  processingAt: Date | null;
  paidAt: Date | null;
  rejectedAt: Date | null;
  rejectReason: string | null;
}

export interface AdminReferrerPixKey {
  pixKeyMasked: string;
  pixKeyType: string;
  activeFrom: Date | null;
  /** Nulo na que vale hoje. */
  replacedAt: Date | null;
}

export type AdminReferrerTab = 'weddings' | 'commissions' | 'payouts';

export type AdminReferrerTabContent =
  | { tab: 'weddings'; weddings: Page<AdminWeddingRow> }
  | { tab: 'commissions'; statement: Page<AdminReferrerStatementEntry> }
  // As chaves que já valeram, da mais nova à mais velha (decisão 424(5)).
  | { tab: 'payouts'; payouts: Page<AdminReferrerPayout>; pixKeyHistory: AdminReferrerPixKey[] };

/** A leitura das Cerimonialistas pela conexão do backoffice (decisão 180(5)). */
export interface AdminReferrersReader {
  list(input: AdminReferrerListQuery & { role: StaffRole }): Promise<Page<AdminReferrerRow>>;
  /**
   * O cabeçalho e a aba, num retrato só: os saldos do cabeçalho conferem com as linhas. Nulo sem
   * o indicador (ou fora dos tipos do lançamento).
   */
  detail(input: {
    referrerId: string;
    role: StaffRole;
    tab: AdminReferrerTab;
    page: number;
    now: Date;
  }): Promise<{ profile: AdminReferrerProfile; content: AdminReferrerTabContent } | null>;
}

export const ADMIN_REFERRERS_READER = Symbol('AdminReferrersReader');
