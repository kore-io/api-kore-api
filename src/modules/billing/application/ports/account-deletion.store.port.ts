import type { PlatformRole } from '@/modules/access/domain/sessions/authenticated-session';
import type { AccountDeletionRequestHold } from './account-deletion-execution.store.port';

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
  | { result: 'not_allowed' | 'not_found' | 'last_admin' | 'invalid_successor' };

/** A conta que o Admin quer excluir, com o que decide as conferências (Conta RN18; D10). */
export interface AccountDeletionSubject {
  userId: string;
  email: string | null;
  status: 'active' | 'blocked' | 'deleted';
  platformRole: PlatformRole;
  /** Os casamentos de que é dona ativa. */
  ownedWeddingIds: string[];
  /** A pessoa indicadora e o documento que ela cadastrou (o hash, nunca o número). */
  referrer: { taxIdType: 'cpf' | 'cnpj' | null; taxIdHash: string | null } | null;
}

export interface AccountDeletionOwner {
  userId: string;
  email: string;
  firstName: string;
  /** Conta bloqueada agora: não entra para cancelar (decisão 492(2)). */
  blocked: boolean;
  /** AAAA-MM-DD do fim do acesso, se a pessoa tem um pedido de exclusão aberto. */
  accessEndsOn: string | null;
}

/** Um casamento da pessoa, depois do pedido, para o e-mail "pedido recebido" (RN19). */
export interface RequesterWedding {
  weddingId: string;
  /** "Ana e Marcos": o casal dentro de uma frase. */
  couple: string;
  /** AAAA-MM-DD: a data da conta ou a que o casal já tinha marcado; nulo se o casamento fica. */
  deletionDate: string | null;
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
    /** Quem a dona de assessoria indicou para ficar à frente dela (484(15)(B)). */
    successorUserId: string | null;
  }): Promise<RequestedAccountDeletion>;
  /** Desfaz o pedido aberto; `none` quando não há. */
  cancel(input: {
    userId: string;
    now: Date;
  }): Promise<{ result: 'ok'; weddingIds: string[] } | { result: 'none' }>;
  /** Os Pix pendentes dos casamentos marcados, travados na ordem do Payment. */
  pendingPaymentIds(input: { weddingIds: string[] }): Promise<string[]>;
  /** Os casamentos de que a pessoa é dona e os que o pedido marcou, lidos depois da marca. */
  requesterWeddings(input: {
    userId: string;
    markedWeddingIds: string[];
  }): Promise<RequesterWedding[]>;
  /** As travas do pedido, pela mesma função que a rotina e a fila do titular leem. */
  holds(input: { requestId: string; now: Date }): Promise<AccountDeletionRequestHold[]>;
  users(input: { userIds: string[] }): Promise<AccountDeletionOwner[]>;
  /** Há partes de comissão desta pessoa que ainda esperam a parcela do cartão (524(4)). */
  installmentsToCome(input: { userId: string }): Promise<boolean>;
  log(input: {
    action: 'user.deletion_requested' | 'user.deletion_canceled';
    userId: string;
    /** Quem fez: o Admin, no pedido dele; sem isso, a própria pessoa. */
    actorUserId?: string;
    data: Record<string, string> | null;
    now: Date;
  }): Promise<void>;

  /** A conta que o Admin quer excluir; nulo se não existe. Pela conexão do backoffice. */
  subject(input: { userId: string }): Promise<AccountDeletionSubject | null>;
  /** Os 4 últimos dígitos do documento de quem pagou o casamento (só a comparação os usa). */
  payerLast4s(input: { weddingId: string }): Promise<string[]>;
  /** A conferência errada fica no log, com quem tentou, e não conta como pedido. */
  logChecksFailed(input: { userId: string; adminUserId: string; now: Date }): Promise<void>;
  /** O Alert do pedido aberto pelo Admin (Conta RN18); entidade `user`. */
  openAdminRequestAlert(input: {
    userId: string;
    requestId: string;
    adminUserId: string;
  }): Promise<void>;
}

export const ACCOUNT_DELETION_STORE = Symbol('AccountDeletionStore');
