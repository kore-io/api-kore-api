/** Os e-mails do pedido de exclusão da conta (Conta RN09; textos da Pena). */
export interface AccountDeletionRequestedNotice {
  /** O pedido que o e-mail responde (RN19): quando sai, o pedido conta como respondido. */
  requestId: string;
  to: string;
  firstName: string;
  /** AAAA-MM-DD do fim do acesso, em Brasília. */
  accessEndsOn: string;
  /** Os casamentos que saem junto (nomes do casal). */
  deletedWeddings: string[];
}

export interface AccountDeletionOtherOwnerNotice {
  to: string;
  firstName: string;
  requesterFirstName: string;
  accessEndsOn: string;
  /** Os casamentos em comum que agora saem junto (D9: o 1º a pedir é avisado). */
  deletedWeddings: string[];
  /** Os que continuam com este dono. */
  keptWeddings: string[];
}

/** A véspera do fim dos 7 dias: ainda dá para cancelar (Conta RN19). */
export interface AccountDeletionEveNotice {
  to: string;
  firstName: string;
  accessEndsOn: string;
}

/**
 * A dona da assessoria saiu (484(15)(B)): a sucessora é avisada de que agora é dona, e os outros
 * membros, de quem ficou à frente. Sem sucessora não há aviso: o Admin indica.
 */
export interface OrganizationOwnerChangedNotice {
  to: string;
  firstName: string;
  organizationName: string;
  /** `successor`: a que passou a ser dona; `member`: os outros membros. */
  role: 'successor' | 'member';
  successorFirstName: string;
}

/** O acesso saiu e a lápide espera a trava (Conta RN11 e RN19). */
export interface AccountDeletionAccessEndedNotice {
  to: string;
  firstName: string;
  hold: {
    kind:
      'refund_window' | 'refund_in_progress' | 'dispute' | 'wedding_blocked' | 'payout_processing';
    until: string | null;
  };
}

/** O contato do casamento passou para o e-mail de login de quem ficou (Conta RN12; 484(14)). */
export interface AccountDeletionContactMovedNotice {
  to: string;
  firstName: string;
}

/** A conta foi excluída: o que saiu e o que a lei manda guardar (Conta RN19). */
export interface AccountDeletionCompletedNotice {
  to: string;
  firstName: string;
}

export interface AccountDeletionMailer {
  requested({ notice }: { notice: AccountDeletionRequestedNotice }): Promise<void>;
  otherOwner({ notice }: { notice: AccountDeletionOtherOwnerNotice }): Promise<void>;
  /** `now`: o relógio injetado, que decide se o dia leva o ano (Brasília). */
  eve({ notice, now }: { notice: AccountDeletionEveNotice; now: Date }): Promise<void>;
  accessEnded({
    notice,
    now,
  }: {
    notice: AccountDeletionAccessEndedNotice;
    now: Date;
  }): Promise<void>;
  completed({ notice }: { notice: AccountDeletionCompletedNotice }): Promise<void>;
  contactMoved({ notice }: { notice: AccountDeletionContactMovedNotice }): Promise<void>;
  organizationOwnerChanged({ notice }: { notice: OrganizationOwnerChangedNotice }): Promise<void>;
}

export const ACCOUNT_DELETION_MAILER = Symbol('AccountDeletionMailer');
