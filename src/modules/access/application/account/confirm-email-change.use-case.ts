import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { maskEmail } from '@/shared/kernel/text/mask-email';
import {
  LoginChallengeExpiredError,
  LoginChallengeLockedError,
} from '@/modules/access/domain/access.errors';
import {
  EMAIL_CHANGE_MAX_ATTEMPTS,
  EmailChangeNotAllowedError,
  EmailChangeTooSoonError,
  nextOwnEmailChangeAt,
  WrongEmailChangeCodeError,
} from '@/modules/access/domain/account/email-change';
import { isLoginChallengeUsable } from '@/modules/access/domain/login/login-challenge-rules';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  EMAIL_CHANGE_MAILER,
  type EmailChangeMailer,
} from '@/modules/access/application/ports/email-change-mailer.port';
import {
  EMAIL_CHANGE_STORE,
  type EmailChangeStore,
} from '@/modules/access/application/ports/email-change-store.port';
import {
  LOGIN_CHALLENGE_SECRETS,
  type LoginChallengeSecrets,
} from '@/modules/access/application/ports/login-challenge-secrets.port';
import {
  SESSION_TOKENS,
  type SessionTokens,
} from '@/modules/access/application/ports/session-token.port';
import { DropPixKeyBySystem } from '@/modules/gifts/application/pix-key/drop-pix-key-by-system.use-case';
import { IpHasher } from '@/modules/logs/infrastructure/providers/ip-hasher';

type Outcome = { email: string } | { error: Error };

/**
 * Confirmar o código (Conta RN02 a RN06): numa transação, a troca, a queda das
 * outras sessões, os convites, o contato do casal e o pedido de chave Pix em
 * andamento; depois do commit, o aviso ao endereço antigo com o Cancelar.
 */
@Injectable()
export class ConfirmEmailChange {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(EMAIL_CHANGE_STORE) private readonly store: EmailChangeStore,
    @Inject(LOGIN_CHALLENGE_SECRETS) private readonly secrets: LoginChallengeSecrets,
    @Inject(SESSION_TOKENS) private readonly tokens: SessionTokens,
    @Inject(EMAIL_CHANGE_MAILER) private readonly mailer: EmailChangeMailer,
    private readonly pixKeys: DropPixKeyBySystem,
    private readonly ipHasher: IpHasher,
  ) {}

  async execute({
    session,
    code,
    ip,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId' | 'sessionId'>;
    code: string;
    ip: string | null;
    now: Date;
  }): Promise<{ email: string }> {
    const { userId, sessionId } = session;
    // O resultado sai da transação antes de virar erro: um erro dentro dela
    // desfaria a tentativa errada já contada.
    const outcome = await this.transaction.run(async (): Promise<Outcome> => {
      await this.store.lockUser({ userId });
      const request = await this.store.openRequest({ userId });
      if (!request || !isLoginChallengeUsable({ challenge: request, now }))
        return { error: new LoginChallengeExpiredError() };
      if (!this.secrets.matchesCode({ code, codeHash: request.codeHash })) {
        const attempts = await this.store.failAttempt({
          requestId: request.id,
          max: EMAIL_CHANGE_MAX_ATTEMPTS,
          now,
        });
        return {
          error:
            attempts < EMAIL_CHANGE_MAX_ATTEMPTS
              ? new WrongEmailChangeCodeError(EMAIL_CHANGE_MAX_ATTEMPTS - attempts)
              : new LoginChallengeLockedError({ newCodeSent: false }),
        };
      }
      const { name } = await this.store.account({ userId });
      const { token, tokenHash } = this.tokens.generate();
      const applied = await this.store.apply({
        id: uuidV7({ now: now.getTime() }),
        requestId: request.id,
        userId,
        sessionId,
        cancelTokenHash: tokenHash,
        now,
      });
      if (applied.result === 'not_allowed') return { error: new EmailChangeNotAllowedError() };
      if (applied.result === 'too_soon') {
        const lastChangedAt = await this.store.lastOwnChangeAt({ userId });
        return {
          error: new EmailChangeTooSoonError(nextOwnEmailChangeAt({ lastChangedAt, now }) ?? now),
        };
      }
      // O endereço ganhou dono entre o pedido e o código: o pedido não serve mais.
      if (applied.result !== 'ok') return { error: new LoginChallengeExpiredError() };

      for (const weddingId of applied.weddingIds)
        await this.pixKeys.execute({ weddingId, reason: 'own_email_changed', now });
      await this.store.log({
        action: 'user.email_changed',
        userId,
        data: { newEmailMasked: maskEmail(applied.newEmail) },
        ipHash: ip ? this.ipHasher.hash({ ip }) : null,
        now,
      });
      this.transaction.schedule(() =>
        this.mailer.changed({
          to: applied.oldEmail,
          name,
          newEmail: applied.newEmail,
          cancelToken: token,
          cancelExpiresAt: applied.cancelExpiresAt,
        }),
      );
      for (const invitation of applied.revokedInvitations)
        this.transaction.schedule(() =>
          this.mailer.invitationRevoked({ ...invitation, invitedEmail: applied.oldEmail }),
        );
      return { email: applied.newEmail };
    });
    if ('error' in outcome) throw outcome.error;
    return outcome;
  }
}
