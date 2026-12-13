export interface UserAccount {
  id: string;
  email: string;
  status: 'active' | 'blocked' | 'deleted';
}

export interface UserAccounts {
  findByEmail({ email }: { email: string }): Promise<UserAccount | null>;
  /**
   * Cria a conta; se outra requisição criou o mesmo e-mail antes, devolve a
   * existente. Lança EmailReservedError, sem criar, no endereço reservado por um
   * Cancelar de troca que ainda vale (Conta RN03).
   */
  createOrGet(input: {
    email: string;
    now: Date;
  }): Promise<{ account: UserAccount; created: boolean }>;
  /** Garante o método de login (RN07: um usuário pode ter e-mail e Google). */
  ensureIdentity({
    userId,
    provider,
    providerSubject,
  }: {
    userId: string;
    provider: 'email' | 'google';
    providerSubject: string;
  }): Promise<void>;
  /**
   * `provenEmail` é o endereço que recebeu o código ou o botão. Se ainda é o da
   * conta, guarda a data e tira a marca de devolução, que a entrega desmente; a de
   * reclamação fica (decisão 509(5)).
   */
  recordLogin(input: { userId: string; now: Date; provenEmail: string | null }): Promise<void>;
  /**
   * Sob a trava do e-mail, confere que a conta ainda é a deste e-mail. Se uma
   * troca valeu entre a leitura da conta e a sessão, derruba esta sessão e o
   * método de login recém-gravado e devolve falso (Conta RN02 e RN03).
   */
  keepLoginIfEmailUnchanged(input: {
    userId: string;
    email: string;
    sessionId: string;
    provider: 'email' | 'google';
    providerSubject: string;
    now: Date;
  }): Promise<boolean>;
}

export const USER_ACCOUNTS = Symbol('UserAccounts');
