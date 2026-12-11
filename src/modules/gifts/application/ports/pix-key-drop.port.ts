import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import type { PixKeyOwner } from '@/modules/gifts/application/ports/pix-key-store.port';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';

/** O que mudou no casamento, ou em quem é dono dele, e derruba o pedido (RN11). */
export type PixKeyDropReason =
  | 'blocked'
  | 'deletion_scheduled'
  | 'requester_removed'
  /** O suporte trocou o e-mail de acesso. */
  | 'access_email_changed'
  /** A própria pessoa trocou (Conta RN02); no banco, o mesmo motivo do suporte. */
  | 'own_email_changed';

/** O pedido que caiu e quem recebe o aviso: as pessoas donas que ficam. */
export interface DroppedPixKey {
  pixKeyId: string;
  kind: PixKeyKind;
  keyMasked: string;
  owners: PixKeyOwner[];
  timezone: string;
}

/**
 * Cancelar pelo sistema o pedido que ainda não vale, na transação de quem causou
 * a queda; grava o log. Nulo se não há pedido em andamento.
 */
export interface PixKeyDrop<Input> {
  drop(input: Input & { now: Date; alertId: string }): Promise<DroppedPixKey | null>;
  /** O aviso na caixa de saída, na mesma transação (decisão 389). */
  addNotice(input: { notice: PixKeyNoticeRow }): Promise<void>;
}

/** Pela transação do backoffice: bloqueio, exclusão agendada e e-mail de acesso. */
export type SystemPixKeyDrop = PixKeyDrop<{
  weddingId: string;
  reason: Exclude<PixKeyDropReason, 'requester_removed'>;
}> & {
  /**
   * O pedido que o Cancelar da troca do e-mail já derrubou (Conta RN03): grava o
   * log e devolve quem recebe o aviso.
   */
  recordCanceledByEmailChange(input: {
    weddingId: string;
    pixKeyId: string;
    kind: PixKeyKind;
    keyMasked: string;
    userId: string;
    now: Date;
  }): Promise<Pick<DroppedPixKey, 'owners' | 'timezone'>>;
};

/** Pela transação de quem sai, ainda como pessoa dona: só o pedido que ela fez. */
export type LeavingOwnerPixKeyDrop = PixKeyDrop<{ weddingId: string; userId: string }>;

export const SYSTEM_PIX_KEY_DROP = Symbol('SystemPixKeyDrop');
export const LEAVING_OWNER_PIX_KEY_DROP = Symbol('LeavingOwnerPixKeyDrop');
