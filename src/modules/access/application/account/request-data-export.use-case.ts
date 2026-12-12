import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { IpHasher } from '@/modules/logs/infrastructure/providers/ip-hasher';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { maskEmail } from '@/shared/kernel/text/mask-email';
import { SessionExpiredError } from '@/modules/access/domain/access.errors';
import { AccountDeletionScheduledError } from '@/modules/access/domain/account/account-deletion';
import {
  DATA_EXPORT_TTL_MS,
  TooManyDataExportsError,
} from '@/modules/access/domain/account/data-export';
import { RecentAccessChangeError } from '@/modules/access/domain/members/recent-access-change';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
import {
  DATA_EXPORT_MAILER,
  type DataExportMailer,
} from '@/modules/access/application/ports/data-export-mailer.port';
import {
  DATA_EXPORT_STORE,
  type DataExportStore,
} from '@/modules/access/application/ports/data-export-store.port';
import {
  SESSION_TOKENS,
  type SessionTokens,
} from '@/modules/access/application/ports/session-token.port';

/**
 * Pedir os dados (Conta RN20 e RN21): login recente, e o link vai ao e-mail da conta, nunca
 * para a tela. Recusado enquanto o Cancelar de uma troca de e-mail valer (484(3)) e nos 7
 * dias da exclusão (RN09); 3 pedidos por dia, e o último link troca os anteriores.
 */
@Injectable()
export class RequestDataExport {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(DATA_EXPORT_STORE) private readonly store: DataExportStore,
    @Inject(SESSION_TOKENS) private readonly tokens: SessionTokens,
    @Inject(DATA_EXPORT_MAILER) private readonly mailer: DataExportMailer,
    private readonly ipHasher: IpHasher,
  ) {}

  async execute({
    session,
    ip,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId' | 'authenticatedAt'>;
    ip: string;
    now: Date;
  }): Promise<{ emailMasked: string; expiresAt: Date }> {
    requireRecentSession({ session, now });
    const { userId } = session;
    const expiresAt = new Date(now.getTime() + DATA_EXPORT_TTL_MS);
    const { token, tokenHash } = this.tokens.generate();
    return this.transaction.run(async () => {
      const requested = await this.store.request({
        id: uuidV7({ now: now.getTime() }),
        userId,
        tokenHash,
        expiresAt,
        now,
      });
      switch (requested.result) {
        case 'recent_access_change':
          throw new RecentAccessChangeError(requested.availableAt);
        case 'too_many':
          throw new TooManyDataExportsError(requested.availableAt);
        case 'scheduled':
          throw new AccountDeletionScheduledError(requested.availableAt);
        case 'not_found':
          throw new SessionExpiredError();
        case 'ok':
          break;
      }
      const name = await this.store.name({ userId });
      await this.store.log({ userId, now, ipHash: this.ipHasher.hash({ ip }) });
      const to = requested.email;
      this.transaction.schedule(() => this.mailer.link({ to, name, token, expiresAt }));
      return { emailMasked: maskEmail(to), expiresAt };
    });
  }
}
