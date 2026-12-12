import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  LoginRequestLimitError,
  LoginRequestTooSoonError,
} from '@/modules/access/domain/access.errors';
import {
  EMAIL_CHANGE_CODE_TTL_MS,
  EmailChangeNotAllowedError,
  EmailChangeTooSoonError,
  nextOwnEmailChangeAt,
  SameEmailError,
} from '@/modules/access/domain/account/email-change';
import {
  evaluateLoginRequestQuota,
  LOGIN_REQUEST_INTERVAL_MS,
  LOGIN_REQUEST_WINDOW_MS,
} from '@/modules/access/domain/login/login-challenge-rules';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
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

/** Nenhum código confere com ele: o endereço já tem dono (RN02; 475, A3). */
const NO_VALID_CODE = '-';

/**
 * Pedir o código no endereço novo (Conta RN01 e RN02), com sessão recente. A
 * resposta é a mesma quando o endereço já é de outra conta, e nos dois casos sai
 * um e-mail, para o tempo também não contar.
 */
@Injectable()
export class RequestEmailChange {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(EMAIL_CHANGE_STORE) private readonly store: EmailChangeStore,
    @Inject(LOGIN_CHALLENGE_SECRETS) private readonly secrets: LoginChallengeSecrets,
    @Inject(EMAIL_CHANGE_MAILER) private readonly mailer: EmailChangeMailer,
  ) {}

  async execute({
    session,
    newEmail,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId' | 'authenticatedAt'>;
    newEmail: string;
    now: Date;
  }): Promise<{ expiresAt: Date; resendAvailableAt: Date }> {
    requireRecentSession({ session, now });
    const { userId } = session;
    const expiresAt = new Date(now.getTime() + EMAIL_CHANGE_CODE_TTL_MS);
    await this.transaction.run(async () => {
      await this.store.lockUser({ userId });
      const account = await this.store.account({ userId });
      if (account.platformRole !== 'none') throw new EmailChangeNotAllowedError();
      if (account.email.toLowerCase() === newEmail) throw new SameEmailError();
      const availableAt = nextOwnEmailChangeAt({
        lastChangedAt: await this.store.lastOwnChangeAt({ userId }),
        now,
      });
      if (availableAt) throw new EmailChangeTooSoonError(availableAt);
      // Os limites do código do login: 60 s entre pedidos e 5 por hora.
      const quota = evaluateLoginRequestQuota({
        recentRequests: await this.store.requestTimesSince({
          userId,
          since: new Date(now.getTime() - LOGIN_REQUEST_WINDOW_MS),
        }),
        now,
      });
      if (!quota.allowed)
        throw quota.reason === 'too_soon'
          ? new LoginRequestTooSoonError({ resendAvailableAt: quota.resendAvailableAt })
          : new LoginRequestLimitError({ retryAfterMinutes: quota.retryAfterMinutes });

      const taken = await this.store.isTaken({ email: newEmail, userId, now });
      const { code, codeHash } = this.secrets.issue();
      await this.store.createRequest({
        id: uuidV7({ now: now.getTime() }),
        userId,
        newEmail,
        codeHash: taken ? NO_VALID_CODE : codeHash,
        expiresAt,
        now,
      });
      this.transaction.schedule(() =>
        taken
          ? this.mailer.addressInUse({ to: newEmail })
          : this.mailer.code({ to: newEmail, code }),
      );
    });
    return { expiresAt, resendAvailableAt: new Date(now.getTime() + LOGIN_REQUEST_INTERVAL_MS) };
  }
}
