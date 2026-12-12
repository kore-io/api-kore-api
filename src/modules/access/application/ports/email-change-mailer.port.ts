/** Os e-mails da troca do próprio e-mail (Conta RN02, RN03 e RN05; textos da Pena). */
export interface EmailChangeMailer {
  /** O código, ao endereço novo. */
  code(input: { to: string; code: string }): Promise<void>;
  /** O endereço já tem conta (ou está reservado): nenhum código sai. */
  addressInUse(input: { to: string }): Promise<void>;
  /** Ao endereço antigo, com o Cancelar. */
  changed(input: {
    to: string;
    name: string | null;
    newEmail: string;
    cancelToken: string;
    cancelExpiresAt: Date;
  }): Promise<void>;
  invitationRevoked(input: {
    to: string;
    inviterName: string | null;
    invitedEmail: string;
  }): Promise<void>;
}

export const EMAIL_CHANGE_MAILER = Symbol('EmailChangeMailer');
