/** Os e-mails do pedido de exclusão da conta (Conta RN09; textos da Pena). */
export interface AccountDeletionRequestedNotice {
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

export interface AccountDeletionMailer {
  requested({ notice }: { notice: AccountDeletionRequestedNotice }): Promise<void>;
  otherOwner({ notice }: { notice: AccountDeletionOtherOwnerNotice }): Promise<void>;
}

export const ACCOUNT_DELETION_MAILER = Symbol('AccountDeletionMailer');
