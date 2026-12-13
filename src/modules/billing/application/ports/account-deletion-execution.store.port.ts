import type { PlannerLeftNotice } from '@/modules/access/application/ports/collaboration-notice-mailer.port';
import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import type { PixKeyOwner } from '@/modules/gifts/application/ports/pix-key-store.port';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';
import type { AccountDeletionHoldKind } from './account-deletion-preview.reader.port';

export interface LeftWedding {
  weddingId: string;
  membershipId: string;
  role: 'owner' | 'collaborator';
}

/** O contato do casamento era um endereço de quem saiu (Conta RN12; 484(14) e 496(2)). */
export interface DepartedContact {
  weddingId: string;
  /** O dono ativo que entrou primeiro, agora o contato; nulo se não sobrou dono. */
  movedTo: { userId: string; email: string; name: string | null } | null;
  /** Quem saiu era do casal, e não da equipe: muda o texto do e-mail. */
  leftOwner: boolean;
  /** Pix, reembolso ou contestação em aberto. */
  moneyPending: boolean;
}

/** O pedido de chave Pix que a pessoa fez e caiu com a saída dela (Chave Pix RN11). */
export interface DroppedKey {
  weddingId: string;
  pixKeyId: string;
  kind: PixKeyKind;
  keyMasked: string;
}

export interface RevokedStaffAccess {
  weddingId: string;
  id: string;
  reason: 'collaborator_left' | 'account_deleted';
}

export type RemovedAccess =
  | {
      result: 'ok';
      userId: string;
      email: string | null;
      name: string | null;
      leftWeddings: LeftWedding[];
      droppedKeys: DroppedKey[];
      revokedStaff: RevokedStaffAccess[];
    }
  | { result: 'not_due' | 'not_found' };

export type LockedTombstone =
  | {
      result: 'ok';
      userId: string;
      weddingIds: string[];
      email: string;
      name: string | null;
    }
  | { result: 'not_pending' };

export interface AccountDeletionRequestHold {
  kind: AccountDeletionHoldKind;
  weddingId: string | null;
  until: Date | null;
}

/** O que aconteceu com uma assessoria cuja dona saiu (484(15)(B)). */
export interface OrganizationSuccession {
  /** `promoted`: a sucessora virou dona; `ownerless`: sem indicação, o Alert foi ao Admin. */
  result: 'promoted' | 'ownerless';
  organizationId: string;
  organizationName: string;
  successor: { userId: string; firstName: string } | null;
  /** Os membros ativos que ficam (a sucessora entre eles), com o e-mail de login. */
  members: { userId: string; email: string; firstName: string }[];
}

/** A conexão do backoffice: o job atravessa as contas (Conta RN10 e RN11). */
export interface AccountDeletionExecutionStore {
  /** Os pedidos de que o job do dia cuida (`today` em Brasília, AAAA-MM-DD). */
  dueRequestIds(input: { today: string }): Promise<string[]>;
  /** Os pedidos cuja véspera ainda não foi avisada. */
  eveRequestIds(input: { today: string }): Promise<string[]>;
  /** Marca a véspera como avisada; nulo se outro job já marcou ou o pedido caiu. */
  markEve(input: { requestId: string; now: Date }): Promise<{
    email: string;
    firstName: string;
    accessEndsOn: string;
    /** Conta bloqueada agora: não entra para cancelar (decisão 492(2)). */
    blocked: boolean;
  } | null>;

  /** Os avisos "a cerimonialista saiu", lidos antes de o Referrer ficar inativo. */
  plannerLeftNotices(input: {
    requestId: string;
    now: Date;
  }): Promise<{ weddingId: string; notices: PlannerLeftNotice[] }[]>;
  removeAccess(input: { requestId: string; now: Date; today: string }): Promise<RemovedAccess>;
  /**
   * O contato dos casamentos de que a pessoa participou, quando é um endereço dela: passa a um
   * dono ou fica nulo. Depois de `removeAccess` ou `lockTombstone`, que travam os casamentos.
   */
  moveContacts(input: { userId: string }): Promise<DepartedContact[]>;
  /**
   * A assessoria cuja dona saiu: quem ela indicou, se ainda é membro ativo, vira dona; sem
   * indicação, abre o Alert ao Admin. Logo depois do acesso sair, com o mesmo `now`.
   */
  promoteSuccessors(input: {
    requestId: string;
    userId: string;
    now: Date;
  }): Promise<OrganizationSuccession[]>;
  /** Os pedidos sem resposta a um dia do prazo de 15 dias ou depois dele; devolve quantos abriu. */
  openDeadlineAlerts(input: { now: Date }): Promise<number>;
  /** O e-mail "pedido recebido" foi aceito pelo servidor de envio: o pedido está respondido. */
  markAnswered(input: { requestId: string; now: Date }): Promise<boolean>;
  /** O e-mail "pedido recebido" não saiu depois de todas as tentativas: Alert ao Admin. */
  openEmailFailedAlert(input: { requestId: string }): Promise<void>;
  /**
   * Guarda o e-mail de quem saiu, cifrado, só para o aviso do repasse de encerramento (Conta
   * RN15), e só quando ainda há saldo, comissão ou repasse a pagar. Antes da lápide apagá-lo.
   */
  keepClosingEmail(input: { userId: string; email: string }): Promise<boolean>;
  /** As pessoas donas que ficam, para o aviso da chave Pix que caiu. */
  pixKeyAudience(input: {
    weddingId: string;
  }): Promise<{ owners: PixKeyOwner[]; timezone: string }>;
  addPixKeyNotice(input: { notice: PixKeyNoticeRow }): Promise<void>;

  lockTombstone(input: { requestId: string }): Promise<LockedTombstone>;
  holds(input: { requestId: string; now: Date }): Promise<AccountDeletionRequestHold[]>;
  /** Verdadeiro na primeira vez que a lápide espera (o e-mail sai uma vez). */
  setHold(input: {
    requestId: string;
    kind: AccountDeletionHoldKind;
    until: Date | null;
  }): Promise<boolean>;
  /** Expurga o casamento marcado e apaga os arquivos do site; devolve false se já saiu. */
  purgeWedding(input: { weddingId: string; requestId: string; now: Date }): Promise<boolean>;
  /** Há partes de comissão desta pessoa que ainda esperam a parcela do cartão (524(4)). */
  installmentsToCome(input: { userId: string }): Promise<boolean>;
  tombstone(input: { requestId: string; now: Date }): Promise<void>;

  log(input: {
    action: string;
    weddingId?: string;
    entityType: string;
    entityId: string;
    data: Record<string, unknown>;
    now: Date;
  }): Promise<void>;
  openFailedAlert(input: { requestId: string; error: string }): Promise<void>;
  /** O casamento ficou sem contato e tem Pix ou reembolso pendente: Alert só do Admin. */
  openContactMissingAlert(input: { weddingId: string }): Promise<void>;
}

export const ACCOUNT_DELETION_EXECUTION_STORE = Symbol('AccountDeletionExecutionStore');
