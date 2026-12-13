export type AccountDeletionHoldKind =
  'refund_window' | 'refund_in_progress' | 'dispute' | 'wedding_blocked' | 'payout_processing';

export interface AccountDeletionPreviewWedding {
  weddingId: string;
  name: string;
  /** AAAA-MM-DD. */
  eventDate: string | null;
  outcome: 'deleted' | 'kept';
  /** Sem dono: a cerimonialista o criou e sai junto (RN14). */
  ownerless: boolean;
  /** AAAA-MM-DD: a do casal, se ele já pediu; senão a da conta. Nulo em `kept`. */
  deletionDate: string | null;
  /** O outro dono já pediu para sair (a prévia do 2º dono). */
  otherOwnerRequested: boolean;
}

export interface AccountDeletionHold {
  kind: AccountDeletionHoldKind;
  weddingName: string | null;
  until: Date | null;
}

export interface AccountDeletionRefundOffer {
  weddingId: string;
  weddingName: string;
  paymentId: string;
  until: Date;
}

export interface AccountDeletionPayout {
  balanceCents: number;
  pendingCents: number;
  /**
   * A data prevista do repasse de encerramento: a da última comissão a liberar (496(1)). Nula
   * sem comissão a liberar, ou com alguma retida, bloqueada ou atrasada, que não tem data.
   */
  expectedDate: Date | null;
  /** Por que não há data (526(2)); com mais de um motivo, o primeiro desta ordem. */
  noDateReason: 'blocked' | 'held' | 'late' | null;
  /** Das que aguardam, as que ainda esperam a parcela do cartão entrar (524(4)). */
  installmentsCents: number;
  /** Dois repasses: o que já está disponível e, depois da última parcela, o resto (524(4)). */
  twoPayouts: boolean;
  /** Uma comissão no prazo, retida ou bloqueada segura também o primeiro repasse (526(3)). */
  firstPayoutWaits: boolean;
  hasTaxId: boolean;
  hasPixKey: boolean;
}

/** Um membro ativo da assessoria da dona, que ela pode indicar para ficar à frente (484(15)). */
export interface AccountDeletionSuccessorCandidate {
  userId: string;
  name: string | null;
  /** Só a própria dona lê; separa pessoas de mesmo nome ou sem nome (486(3)). */
  email: string;
}

export interface AccountDeletionPreviewData {
  /** Quem não é `none` não exclui pelo app (RN17). */
  platformRole: 'none' | 'admin' | 'support';
  weddings: AccountDeletionPreviewWedding[];
  holds: AccountDeletionHold[];
  refundOffers: AccountDeletionRefundOffer[];
  payout: AccountDeletionPayout | null;
  /** Vazia quase sempre: só a dona de assessoria com outro membro ativo tem a quem indicar. */
  successorCandidates: AccountDeletionSuccessorCandidate[];
}

/**
 * A leitura da prévia na transação da requisição, com a RLS: só o que a própria
 * pessoa vê (o pedido do outro dono chega pela função de leitura, 484(8); a
 * prévia usa leitura sem FOR UPDATE).
 */
export interface AccountDeletionPreviewReader {
  read(input: { userId: string; now: Date }): Promise<AccountDeletionPreviewData>;
}

export const ACCOUNT_DELETION_PREVIEW_READER = Symbol('AccountDeletionPreviewReader');
