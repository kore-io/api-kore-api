import type { PixKeyType } from '@/shared/kernel/pix/pix-key';
import type { PayoutStuckReason } from '@/modules/billing/domain/payouts/payout-failure-reason';

/** O repasse travado, com o que o Pagar confere (Repasse RN05; B7-3). */
export interface LockedPayout {
  id: string;
  status: 'requested' | 'held' | 'processing' | 'paid' | 'rejected';
  amountCents: number;
  externalRef: string;
  referrerId: string;
  referrerUserId: string;
  referrerStatus: 'active' | 'blocked' | 'inactive';
  /** O repasse de encerramento da conta excluída (Conta RN15): o indicador está inativo. */
  isClosing: boolean;
  /** Uma troca da chave confirmada que ainda não vale. */
  pixKeyChangePending: boolean;
  /** A soma das comissões não estornadas e dos ajustes do repasse. */
  itemsCents: number;
  /** Comissões `blocked` ou `held` dentro do repasse (o Pagar recusa). */
  heldCommissions: number;
  pixKey: { type: PixKeyType; encrypted: string };
  /** O motivo da última tentativa sem resultado deste processamento, ou da falha. */
  lastError: string | null;
  /** Quando o gateway aceitou o Pix deste processamento (517(2)); nulo: ainda não se sabe dele. */
  transferAcceptedAt: Date | null;
}

/**
 * As escritas do repasse pelo worker e pelo backoffice (kore_backoffice), na
 * transação corrente da BackofficeTransaction (Repasse RN05 a RN08).
 */
export interface PayoutLedger {
  /** Trava o Referrer e depois o Payout (a ordem de trava, G2). Nulo: não existe. */
  lock(input: { payoutId: string }): Promise<LockedPayout | null>;
  /**
   * requested → processing, com quem tocou em Pagar (o commit vem antes do Pix;
   * G1), e o log `payout.processing` com o valor, o indicador e a chave de
   * idempotência (Backoffice - cobrança RN01; D19).
   */
  markProcessing(input: {
    payoutId: string;
    paidByUserId: string;
    idempotencyKey: string;
    now: Date;
  }): Promise<void>;
  /** Este Pagar já passou com esta chave (o replay; decisão 259(3)). */
  paidWithKey(input: { payoutId: string; idempotencyKey: string }): Promise<boolean>;
  /** O log `payout.retried`: quem tentou, o que a consulta achou e o resultado (RN01). */
  recordRetry(input: {
    payoutId: string;
    adminUserId: string;
    gatewayStatus: string;
    result: string;
    now: Date;
  }): Promise<void>;
  /**
   * processing → paid: as comissões ficam pagas; a estornada durante o Pix
   * (B6-4) também, e ganha o ajuste negativo do mesmo valor.
   */
  markPaid(input: { payoutId: string; transferId: string; now: Date }): Promise<void>;
  /**
   * Falha definitiva: processing → requested, com o motivo; a comissão
   * estornada durante o Pix vira reversed (e o repasse fica retido, RN06 (a)).
   */
  markFailed(input: { payoutId: string; reason: string; now: Date }): Promise<void>;
  /** Sem resposta do gateway, ou sem decifrar a chave: fica processing, só com o erro (B7-2). */
  markStuck(input: { payoutId: string; error: PayoutStuckReason; now: Date }): Promise<void>;
  /** O gateway aceitou ou achou o Pix: guarda desde quando e limpa o erro (517(2)). */
  markAccepted(input: { payoutId: string; acceptedAt: Date }): Promise<void>;
  /** O sistema resolve o `payout_failed` aberto, com o log `alert.resolved` (517(1)). */
  resolveFailedAlert(input: { payoutId: string; now: Date }): Promise<void>;
  /** O alerta `payout_failed`, um aberto por repasse: o já aberto recebe o motivo novo (516(4)). */
  openFailedAlert(input: { payoutId: string; reason: string }): Promise<void>;
  /** Há o alerta `payout_failed` aberto do repasse (o Tentar de novo pede; decisão 355(1)). */
  hasOpenFailedAlert(input: { payoutId: string }): Promise<boolean>;
  /** Os repasses em processamento, para a conciliação diária. */
  processingPayoutIds(input: { payoutId?: string }): Promise<string[]>;
  /** O repasse da referência externa (o webhook do Pix de saída). */
  payoutIdByReference(input: { externalRef: string }): Promise<string | null>;
  /**
   * Para os e-mails: o e-mail e o primeiro nome de quem indicou. Com a conta em lápide, o
   * e-mail é o guardado cifrado para o encerramento (Conta RN15); sem ele, nulo, e o aviso não
   * sai (o Pix e o repasse já pagos nunca dependem do e-mail).
   */
  recipient(input: { userId: string }): Promise<{
    email: string | null;
    firstName: string | null;
    /** O acesso já saiu (a exclusão da conta passou dos 7 dias), com ou sem a lápide. */
    accountClosed: boolean;
  }>;
  /**
   * Depois do pago de quem já saiu: falta só o último repasse do encerramento, o que espera as
   * parcelas do cartão (524(4)).
   */
  lastClosingPayoutToCome(input: {
    referrerId: string;
    isClosing: boolean;
    now: Date;
  }): Promise<boolean>;
}

export const PAYOUT_LEDGER = Symbol('PayoutLedger');
