import type {
  ReleaseBlockReason,
  ReleaseRefusal,
} from '@/modules/billing/domain/payouts/payout-release';

/** As abas da fila de Repasses (Backoffice - cobrança RN09). */
export const PAYOUT_QUEUE_TABS = ['requested', 'held', 'history'] as const;
export type PayoutQueueTab = (typeof PAYOUT_QUEUE_TABS)[number];

export interface PayoutQueueRow {
  id: string;
  status: 'requested' | 'held' | 'processing' | 'paid' | 'rejected';
  /** O repasse de encerramento da conta excluída (Conta RN15; C17). */
  closing: boolean;
  referrer: { id: string; kind: 'planner' | 'seller'; name: string; accountDeleted: boolean };
  amountCents: number;
  /** A chave do pedido, mascarada. */
  pixKeyMasked: string;
  /** O tipo da chave gravada no pedido (decisão 424(2)). */
  pixKeyType: string;
  /** O comprovante do Pix: nulo até o Pix de saída do Asaas (decisão 424(1)). */
  receiptUrl: string | null;
  requestedAt: Date;
  holdReason: string | null;
  /** O que segura o repasse: as comissões estornadas, em estorno, em contestação ou bloqueadas. */
  heldCommissions: {
    coupleNames: string | null;
    amountCents: number;
    status: string;
    /** Só na bloqueada: "Comissão bloqueada: casamento de {casal} bloqueado" (decisão 284(3)). */
    blockReason: string | null;
    /** Pelo status do pagamento: o holdReason do repasse guarda só o último motivo. */
    heldBy: 'refund' | 'dispute' | null;
  }[];
  /** A troca da chave que ainda não vale: quando vale. */
  pixKeyActiveFrom: Date | null;
  /** O valor do Liberar: sem as comissões estornadas e bloqueadas, com os ajustes. */
  releaseAmountCents: number | null;
  /** No retido, por que o Liberar está desabilitado; a mesma regra da rota (424(4)). */
  releaseBlock: { reason: ReleaseBlockReason; minimumCents: number } | null;
  /** No em processamento, com a falha aberta (424(3)). */
  canRetry: boolean;
  processingAt: Date | null;
  lastError: string | null;
  paidAt: Date | null;
  rejectedAt: Date | null;
  rejectReason: string | null;
}

/**
 * O encerramento de quem saiu que ainda não tem repasse para listar (Conta RN15; contrato
 * 484 v2 g): "encerramento em conferência" ou sem chave.
 */
export interface ClosingCheckRow {
  referrerId: string;
  /** Nulo na conta excluída: a lápide apaga o nome. */
  name: string | null;
  accountDeleted: boolean;
  state: 'checking' | 'no_pix_key';
  reason: 'open_payout' | 'recent_pix_key' | 'rejected_payout' | null;
  balanceCents: number;
  since: Date;
}

export type RejectResult =
  | { result: 'rejected'; referrerUserId: string }
  | { result: 'not_found' }
  | { result: 'conflict'; status: string };

export type ReleaseResult =
  | { result: 'released'; amountCents: number }
  | { result: 'not_found' }
  | { result: 'conflict'; status: string }
  | ReleaseRefusal;

/**
 * A fila de Repasses do Admin (Backoffice - cobrança RN09), na transação
 * corrente da BackofficeTransaction, com a ordem única de trava (Referrer →
 * Payout → Commission; Publicar e pagar RN18).
 */
export interface PayoutAdminStore {
  queue(input: { tab: PayoutQueueTab; referrerId?: string; page: number; now: Date }): Promise<{
    items: PayoutQueueRow[];
    total: number;
    pageSize: number;
    closingChecks: ClosingCheckRow[];
  }>;
  /** Recusar: as comissões e os ajustes saem do pedido, que não conta para os 30 dias. */
  reject(input: {
    payoutId: string;
    byUserId: string;
    reason: string;
    now: Date;
  }): Promise<RejectResult>;
  /**
   * Liberar o retido: sem as comissões estornadas e bloqueadas (que saem do
   * pedido), a partir do repasse mínimo; volta a Solicitado.
   */
  release(input: { payoutId: string; byUserId: string; now: Date }): Promise<ReleaseResult>;
}

export const PAYOUT_ADMIN_STORE = Symbol('PayoutAdminStore');
