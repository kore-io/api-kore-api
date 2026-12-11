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
  /** A data prevista do repasse de encerramento (a primeira comissão a liberar). */
  expectedDate: Date | null;
  hasTaxId: boolean;
  hasPixKey: boolean;
}

export interface AccountDeletionPreviewData {
  /** Quem não é `none` não exclui pelo app (RN17). */
  platformRole: 'none' | 'admin' | 'support';
  weddings: AccountDeletionPreviewWedding[];
  holds: AccountDeletionHold[];
  refundOffers: AccountDeletionRefundOffer[];
  payout: AccountDeletionPayout | null;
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
