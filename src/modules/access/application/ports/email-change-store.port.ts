import type { PlatformRole } from '@/modules/access/domain/sessions/authenticated-session';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';

export interface EmailChangeAccount {
  email: string;
  name: string | null;
  platformRole: PlatformRole;
}

export interface OpenEmailChangeRequest {
  id: string;
  codeHash: string;
  expiresAt: Date;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
}

/** O convite que a troca derrubou, para avisar quem convidou (RN05). */
export interface RevokedInvitationNotice {
  to: string;
  inviterName: string | null;
}

export type AppliedEmailChange =
  | {
      result: 'ok';
      oldEmail: string;
      newEmail: string;
      cancelExpiresAt: Date;
      /** Os casamentos em que a pessoa é dona: o pedido de chave Pix deles cai. */
      weddingIds: string[];
      revokedInvitations: RevokedInvitationNotice[];
    }
  | { result: 'expired' | 'not_allowed' | 'too_soon' | 'email_taken' };

export interface CanceledWeddingKey {
  weddingId: string;
  pixKeyId: string;
  kind: PixKeyKind;
  keyMasked: string;
}

export type CanceledEmailChange =
  | {
      result: 'ok';
      userId: string;
      weddingKeys: CanceledWeddingKey[];
      referrerKeyCanceled: boolean;
      deletionCanceled: boolean;
    }
  | { result: 'used' | 'expired' | 'unavailable' };

/**
 * As escritas da troca do próprio e-mail, pela conexão do backoffice e dentro da
 * BackofficeTransaction: quem grava são as funções do banco (484(8)).
 */
export interface EmailChangeStore {
  /** Uma troca por conta de cada vez, até o fim da transação. */
  lockUser(input: { userId: string }): Promise<void>;
  account(input: { userId: string }): Promise<EmailChangeAccount>;
  lastOwnChangeAt(input: { userId: string }): Promise<Date | null>;
  requestTimesSince(input: { userId: string; since: Date }): Promise<Date[]>;
  /** Já é de outra conta, ou está reservado por um Cancelar que vale. */
  isTaken(input: { email: string; userId: string; now: Date }): Promise<boolean>;
  createRequest(input: {
    id: string;
    userId: string;
    newEmail: string;
    codeHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<void>;
  openRequest(input: { userId: string }): Promise<OpenEmailChangeRequest | null>;
  /** Soma a tentativa errada (e invalida na última); devolve o total. */
  failAttempt(input: { requestId: string; max: number; now: Date }): Promise<number>;
  apply(input: {
    id: string;
    requestId: string;
    userId: string;
    sessionId: string;
    cancelTokenHash: string;
    now: Date;
  }): Promise<AppliedEmailChange>;
  cancel(input: { tokenHash: string; alertId: string; now: Date }): Promise<CanceledEmailChange>;
  log(input: {
    action: 'user.email_changed' | 'user.email_change_canceled';
    userId: string;
    data: Record<string, string>;
    ipHash: string | null;
    now: Date;
  }): Promise<void>;
}

export const EMAIL_CHANGE_STORE = Symbol('EmailChangeStore');
