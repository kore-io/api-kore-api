import type { PlatformRole } from '@/modules/access/domain/sessions/authenticated-session';

export interface AccountDeletionAccount {
  email: string;
  name: string | null;
  platformRole: PlatformRole;
}

/** Um outro dono dos casamentos da pessoa, para o aviso (Conta RN09; D9). */
export interface OtherOwnerOfRequester {
  weddingId: string;
  userId: string;
  /** O casamento ganhou a marca: sai junto com a conta. */
  marked: boolean;
  /** Esse outro dono já tinha pedido a exclusão dele (o 1º, avisado da mudança). */
  requested: boolean;
}

export type RequestedAccountDeletion =
  | {
      result: 'ok';
      requestId: string;
      accessEndsOn: string;
      weddingIds: string[];
      otherOwners: OtherOwnerOfRequester[];
    }
  | { result: 'scheduled'; accessEndsOn: string }
  | { result: 'recent_access_change'; availableAt: Date }
  | { result: 'not_allowed' | 'not_found' };

export interface AccountDeletionOwner {
  userId: string;
  email: string;
  firstName: string;
}

/**
 * As escritas do pedido de exclusão, pela conexão do backoffice e dentro da
 * BackofficeTransaction: quem grava são as funções do banco (484(8)).
 */
export interface AccountDeletionStore {
  account(input: { userId: string }): Promise<AccountDeletionAccount>;
  request(input: {
    id: string;
    userId: string;
    origin: 'self' | 'admin';
    adminUserId: string | null;
    reason: string | null;
    receivedOn: string | null;
    endsOn: string;
    now: Date;
  }): Promise<RequestedAccountDeletion>;
  /** Desfaz o pedido aberto; `none` quando não há. */
  cancel(input: {
    userId: string;
    now: Date;
  }): Promise<{ result: 'ok'; weddingIds: string[] } | { result: 'none' }>;
  /** Os Pix pendentes dos casamentos marcados, travados na ordem do Payment. */
  pendingPaymentIds(input: { weddingIds: string[] }): Promise<string[]>;
  weddingNames(input: { weddingIds: string[] }): Promise<Map<string, string>>;
  users(input: { userIds: string[] }): Promise<AccountDeletionOwner[]>;
  log(input: {
    action: 'user.deletion_requested' | 'user.deletion_canceled';
    userId: string;
    data: Record<string, string> | null;
    now: Date;
  }): Promise<void>;
}

export const ACCOUNT_DELETION_STORE = Symbol('AccountDeletionStore');
