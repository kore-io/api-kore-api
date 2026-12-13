import type { CommissionStatus } from '@/modules/backoffice/domain/referrer-admin';

export interface LockedReferrer {
  id: string;
  userId: string;
  status: 'active' | 'blocked' | 'inactive';
  userStatus: 'active' | 'blocked' | 'deleted';
}

/** Uma parte da comissão de um pagamento; o Pix e à vista têm uma só (decisão 524(1)). */
export interface LockedCommission {
  id: string;
  installmentNumber: number;
  referrerId: string;
  status: CommissionStatus;
  amountCents: number;
  availableAt: Date;
  /** Quando a parcela dela entrou na conta do Kore; sem isso, não libera (524(1)). */
  receivedAt: Date | null;
  payoutId: string | null;
  /** O estado do repasse dela, travado antes da comissão (G2). */
  payoutStatus: 'requested' | 'held' | 'processing' | 'paid' | 'rejected' | null;
  /** O casamento da comissão está bloqueado (decisão 284(3)); lido sem trava. */
  weddingBlocked: boolean;
  /** O status do pagamento dela: em disputa ou em estorno, o desbloqueio a retém (290(4)). */
  paymentStatus: string;
}

/**
 * As escritas das ações do Admin na cerimonialista (Backoffice - cobrança
 * RN08), pelo kore_backoffice, na transação corrente, com os logs. A ordem de
 * trava é Referrer, depois Commission e Payout (G2).
 */
export interface ReferrerAdminStore {
  lockReferrer(input: { referrerId: string }): Promise<LockedReferrer | null>;
  /**
   * Todas as partes do pagamento da comissão, em ordem: a tela mostra uma linha por pagamento, com
   * o id da primeira parte, que pode já estar paga. Trava o Referrer, os repasses delas e depois as
   * partes (G2). Vazia quando a comissão não existe.
   */
  lockCommissionParts(input: { commissionId: string }): Promise<LockedCommission[]>;

  /**
   * O User e o Referrer bloqueados, as sessões encerradas, o repasse pedido
   * retido (`referrer_blocked`) e o log `referrer.blocked`.
   */
  blockReferrer(input: {
    referrer: LockedReferrer;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<{ heldPayoutIds: string[] }>;
  /** O User e o Referrer ativos de novo e o log `referrer.unblocked`. */
  unblockReferrer(input: {
    referrer: LockedReferrer;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<void>;

  /**
   * As partes bloqueadas (`admin`), o repasse pedido com elas retido (só há um aberto por
   * indicador) e um log `commission.blocked` por parte.
   */
  blockCommission(input: {
    parts: readonly LockedCommission[];
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<{ heldPayoutId: string | null }>;
  /** Um log `commission.unblocked` por parte: o fim da disputa o procura em cada uma (296(3)). */
  unblockCommission(input: {
    parts: readonly (LockedCommission & { nextStatus: 'pending' | 'available' | 'held' })[];
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<void>;

  /** O CommissionAdjustment manual, o log `commission.adjusted` e, se pedido, o Alert. */
  addAdjustment(input: {
    referrerId: string;
    amountCents: number;
    reason: string;
    adminUserId: string;
    openAlert: boolean;
    now: Date;
  }): Promise<{ adjustmentId: string }>;

  /**
   * O documento novo e, na mesma transação, a autoindicação de novo nas
   * comissões pendentes e disponíveis (o repasse pedido com uma delas fica
   * retido) e o log `referrer.tax_id_corrected`, sem o documento.
   */
  correctTaxId(input: {
    referrerId: string;
    type: 'cpf' | 'cnpj';
    encrypted: string;
    hash: string;
    version: number;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<'ok' | 'in_use'>;
}

export const REFERRER_ADMIN_STORE = Symbol('ReferrerAdminStore');
