import type { AccountDeletionHoldKind } from './account-deletion-preview.reader.port';

/** Os e-mails do pedido de exclusão da conta (Conta RN09 e RN19; decisão 491). */
export interface AccountDeletionRequestedNotice {
  /** O pedido que o e-mail responde (RN19): quando sai, o pedido conta como respondido. */
  requestId: string;
  to: string;
  firstName: string;
  /** AAAA-MM-DD do fim do acesso, em Brasília. */
  accessEndsOn: string;
  /** O Admin abriu o pedido, de quem escreveu por outro canal (RN18). */
  openedByAdmin: boolean;
  /** Conta bloqueada no envio: não entra para cancelar, escreve para a privacidade (492(2)). */
  blocked: boolean;
  /** Os casamentos que saem, cada um com a sua data (AAAA-MM-DD). */
  deletedWeddings: { couple: string; deletionDate: string }[];
  /** Os casamentos que continuam com a outra pessoa do casal. */
  keptWeddings: { couple: string }[];
  /** O que adia parte da exclusão, uma linha por tipo; `until` é o último dia, em Brasília. */
  holds: { kind: AccountDeletionHoldKind; until: string | null }[];
  /** Há parcelas do cartão a entrar: o e-mail fica guardado até o último repasse (524(4)). */
  keepsEmailForPayouts: boolean;
}

/**
 * O que acontece com o casamento em comum:
 * - `kept`: fica com quem recebe o aviso;
 * - `deleted`: quem recebe já tinha pedido, e agora o casamento sai junto (D9);
 * - `already_leaving`: o casal já tinha posto o casamento em exclusão, com data própria.
 */
export type OtherOwnerWeddingOutcome = 'kept' | 'deleted' | 'already_leaving';

export interface AccountDeletionOtherOwnerNotice {
  to: string;
  firstName: string;
  requesterFirstName: string;
  accessEndsOn: string;
  outcome: OtherOwnerWeddingOutcome;
  /**
   * Quem recebe está com a conta bloqueada e não entra para cancelar a própria exclusão: o dia
   * (AAAA-MM-DD) em que o acesso dessa pessoa termina (decisão 495). Nulo se ela pode entrar.
   */
  withdrawInWritingBy: string | null;
}

/** A véspera do fim dos 7 dias: ainda dá para cancelar (Conta RN19). */
export interface AccountDeletionEveNotice {
  to: string;
  firstName: string;
  accessEndsOn: string;
  /** Conta bloqueada no envio (492(2)). */
  blocked: boolean;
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
    kind: AccountDeletionHoldKind;
    until: string | null;
  };
}

/** O contato do casamento passou para o e-mail de login de quem ficou (Conta RN12; 484(14)). */
export interface AccountDeletionContactMovedNotice {
  to: string;
  firstName: string;
  /** Quem excluiu a conta era do casal; falso para colaboradora ou cerimonialista (496(2)). */
  leftOwner: boolean;
}

/** A conta foi excluída: o que saiu e o que a lei manda guardar (Conta RN19). */
export interface AccountDeletionCompletedNotice {
  to: string;
  firstName: string;
  /** Há parcelas do cartão a entrar: o e-mail fica guardado até o último repasse (524(4)). */
  keepsEmailForPayouts: boolean;
}

export interface AccountDeletionMailer {
  /** `now`: o relógio injetado, que decide se o dia leva o ano (Brasília). */
  requested({ notice, now }: { notice: AccountDeletionRequestedNotice; now: Date }): Promise<void>;
  otherOwner({
    notice,
    now,
  }: {
    notice: AccountDeletionOtherOwnerNotice;
    now: Date;
  }): Promise<void>;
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
