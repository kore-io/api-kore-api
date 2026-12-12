import type { PixKeyType } from '@/shared/kernel/pix/pix-key';
import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import type { PixKeyKind, PixKeyRecord } from '@/modules/gifts/domain/pix-key-view';

export type PixKeyLockCause = 'access_email' | 'owners';

/** O que as funções de escrita recusam, em comum. */
export type PixKeyRefusal =
  | { result: 'not_owner' | 'blocked' | 'deletion_scheduled' | 'not_found' }
  | { result: 'recent_access_change'; availableAt: Date; cause: PixKeyLockCause };

export type PixKeyRequestResult =
  | { result: 'ok'; kind: PixKeyKind; keyMasked: string }
  | { result: 'change_pending'; requestedAt: Date; activeFrom: Date | null }
  | { result: 'rate_limited' }
  | PixKeyRefusal;

export type PixKeyConfirmResult =
  | {
      result: 'ok';
      id: string;
      kind: PixKeyKind;
      status: 'active' | 'pending_activation';
      activeFrom: Date;
      keyMasked: string;
      holderName: string;
      city: string;
      /** A primeira chave do casamento passou a valer agora, uma vez só (RN18). */
      firstActivation: boolean;
      /** A data saiu do Cancelar da troca do e-mail de quem pediu (Conta RN04). */
      afterEmailChange: boolean;
    }
  | { result: 'expired' }
  | PixKeyRefusal;

/** A pessoa dona que recebe os e-mails (RN14). */
export interface PixKeyOwner {
  userId: string;
  email: string;
  firstName: string | null;
  /** Como ela aparece no e-mail da outra pessoa: o primeiro nome ou o do casal. */
  displayName: string;
}

/** A chave do casamento, na transação da requisição (RLS ligada; grava pelas funções). */
export interface PixKeyStore {
  request(input: {
    id: string;
    weddingId: string;
    /** Só o nome e a cidade: a chave é a ativa. */
    key: { type: PixKeyType; encrypted: string; hash: string; masked: string } | null;
    holderName: string;
    city: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
    alertId: string;
  }): Promise<PixKeyRequestResult>;
  confirm(input: {
    weddingId: string;
    tokenHash: string;
    now: Date;
    alertId: string;
  }): Promise<PixKeyConfirmResult>;
  /** Cancelar pelo app o pedido que ainda não vale (RN10). */
  cancel(input: {
    weddingId: string;
    id: string;
    now: Date;
    alertId: string;
  }): Promise<{ result: 'ok'; kind: PixKeyKind; keyMasked: string } | PixKeyRefusal>;
  /** O aviso na caixa de saída, na transação da escrita (decisão 389). */
  addNotice(input: { notice: PixKeyNoticeRow }): Promise<void>;
  addCancelToken(input: {
    id: string;
    weddingId: string;
    pixKeyId: string;
    userId: string;
    tokenHash: string;
    now: Date;
  }): Promise<void>;
  /** As linhas que a pessoa pode ler: todas para o casal e o Admin no Ver como o casal. */
  rows(input: { weddingId: string }): Promise<(PixKeyRecord & RequestedBy)[]>;
  /** O que quem não é pessoa dona vê: a chave em vigor e a data da troca (RN01). */
  memberView(input: { weddingId: string; now: Date }): Promise<{
    current: Pick<
      PixKeyRecord,
      'keyType' | 'keyMasked' | 'holderName' | 'city' | 'activeFrom'
    > | null;
    changeActiveFrom: Date | null;
  }>;
  /** A trava de 48 h para as pessoas donas (RN05); nulo sem trava. */
  accessLock(input: {
    weddingId: string;
    now: Date;
    /** Na troca e no nome ou cidade; a primeira chave só olha o e-mail de acesso. */
    ownerChanges: boolean;
  }): Promise<{ availableAt: Date; cause: PixKeyLockCause } | null>;
  /** As pessoas donas ativas (nunca um convite pendente). */
  owners(input: { weddingId: string }): Promise<PixKeyOwner[]>;
  weddingTimezone(input: { weddingId: string }): Promise<string>;
  /** No Ver como o casal: a sessão é de um Admin (RN12). */
  supportSessionIsAdmin(): Promise<boolean>;
}

export interface RequestedBy {
  requestedByName: string | null;
  requestedByEmail: string | null;
  /** Conta excluída (Conta RN11): nome e e-mail vêm nulos. */
  requestedByAccountDeleted: boolean;
}

export const PIX_KEY_STORE = Symbol('PixKeyStore');
