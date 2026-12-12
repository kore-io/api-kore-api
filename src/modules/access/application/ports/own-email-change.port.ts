/** A última troca própria da pessoa, na transação dela (a RLS só mostra a dela). */
export interface OwnEmailChange {
  latest(input: {
    userId: string;
  }): Promise<{ changedAt: Date; cancelExpiresAt: Date; canceledAt: Date | null } | null>;
}

export const OWN_EMAIL_CHANGE = Symbol('OwnEmailChange');
