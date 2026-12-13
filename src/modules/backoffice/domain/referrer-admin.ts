import { isPayoutOpenToBlock } from '@/modules/billing/domain/payouts/commission';

/**
 * As ações do Admin na cerimonialista (Backoffice - cobrança RN08; decisões
 * 68, 74 e 230 D15; revisões técnicas B6-7, B10-4 e B10-7).
 */
export type CommissionStatus = 'pending' | 'available' | 'paid' | 'reversed' | 'blocked' | 'held';

/**
 * B10-4: só a pendente e a disponível se bloqueiam, fora de repasse ou num
 * repasse pedido ou retido. A de um repasse em processamento ou pago segue o
 * Pix (Repasse B6-4): bloqueá-la a deixaria presa a um repasse pago.
 */
export const isCommissionBlockable = ({
  status,
  payoutStatus = null,
}: {
  status: CommissionStatus;
  payoutStatus?: string | null;
}) => (status === 'pending' || status === 'available') && isPayoutOpenToBlock(payoutStatus);

/**
 * Desbloquear: a comissão volta a seguir o prazo de liberação; com o pagamento
 * ainda em disputa ou em estorno, vai a `held` e segue o desfecho dele
 * (decisão 290(4); Comissões RN05 e RN06).
 */
export const unblockedStatus = ({
  availableAt,
  receivedAt,
  paymentStatus,
  now,
}: {
  availableAt: Date;
  /** Sem a parcela na conta do Kore, continua a aguardar (decisão 524(1)). */
  receivedAt: Date | null;
  paymentStatus: string;
  now: Date;
}): 'pending' | 'available' | 'held' => {
  if (paymentStatus === 'disputed' || paymentStatus === 'refund_requested') return 'held';
  return receivedAt !== null && availableAt.getTime() <= now.getTime() ? 'available' : 'pending';
};

/**
 * B10-7: o ajuste positivo acima de R$ 500,00 abre o Alert `manual_adjustment`
 * (enquanto houver um Admin só).
 */
export const MANUAL_ADJUSTMENT_ALERT_CENTS = 50_000;
export const opensManualAdjustmentAlert = ({ amountCents }: { amountCents: number }) =>
  amountCents > MANUAL_ADJUSTMENT_ALERT_CENTS;

export class ReferrerNotFoundError extends Error {
  override name = 'ReferrerNotFoundError';
}

/**
 * 403 ACTION_NOT_ALLOWED: a conta foi excluída (Conta RN15; 499(5)). Bloquear não tem mais efeito
 * e o documento é a conferência da chave do encerramento.
 */
export class ReferrerAccountClosedError extends Error {
  override name = 'ReferrerAccountClosedError';
}

/** O acesso já saiu, com ou sem a lápide. */
export const isReferrerAccountClosed = ({
  status,
  userStatus,
}: {
  status: string;
  userStatus: string;
}) => status === 'inactive' || userStatus === 'deleted';

export class CommissionNotFoundError extends Error {
  override name = 'CommissionNotFoundError';
}

/** 409 COMMISSION_NOT_BLOCKABLE: paga, estornada, retida ou já bloqueada (e, no desbloqueio, a que não está bloqueada). */
export class CommissionNotBlockableError extends Error {
  override name = 'CommissionNotBlockableError';
  constructor(readonly status: CommissionStatus) {
    super();
  }
}

export class ReferrerTaxIdInUseError extends Error {
  override name = 'ReferrerTaxIdInUseError';
}

/** 409 NOT_CLOSING: a conta não está em encerramento (Conta RN15). */
export class NotClosingError extends Error {
  override name = 'NotClosingError';
}

/** 409 PAYOUT_OPEN: há repasse aberto; a chave não troca por baixo dele (Conta RN15). */
export class ClosingPayoutOpenError extends Error {
  override name = 'ClosingPayoutOpenError';
}

export class InvalidReferrerTaxIdError extends Error {
  override name = 'InvalidReferrerTaxIdError';
}

export class ReferrerAlreadyBlockedError extends Error {
  override name = 'ReferrerAlreadyBlockedError';
}

export class ReferrerNotBlockedError extends Error {
  override name = 'ReferrerNotBlockedError';
}
