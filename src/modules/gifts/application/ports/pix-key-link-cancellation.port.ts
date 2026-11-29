import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import type { PixKeyOwner } from '@/modules/gifts/application/ports/pix-key-store.port';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';

/** O que o aviso do cancelamento precisa saber. */
export interface CanceledByLink {
  weddingId: string;
  kind: PixKeyKind;
  owners: PixKeyOwner[];
  timezone: string;
}

/**
 * O cancelar pelo e-mail, sem login (Chave Pix do casal RN10), na transação do
 * backoffice: cancela pelo hash do token e grava o log. Nulo se o link não vale.
 */
export interface PixKeyLinkCancellation {
  cancel(input: {
    tokenHash: string;
    ipHash: string | null;
    now: Date;
    alertId: string;
  }): Promise<CanceledByLink | null>;
  /** O aviso na caixa de saída, na mesma transação (decisão 389). */
  addNotice(input: { notice: PixKeyNoticeRow }): Promise<void>;
}

export const PIX_KEY_LINK_CANCELLATION = Symbol('PixKeyLinkCancellation');
