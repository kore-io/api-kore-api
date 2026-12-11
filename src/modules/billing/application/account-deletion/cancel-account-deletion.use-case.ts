import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { NoAccountDeletionError } from '@/modules/access/domain/account/account-deletion';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
import {
  ACCOUNT_DELETION_STORE,
  type AccountDeletionStore,
} from '@/modules/billing/application/ports/account-deletion.store.port';

/**
 * Cancelar a exclusão da conta (Conta RN09): só o botão, com login recente;
 * entrar de novo não cancela. A função do banco desfaz a marca e a data dos
 * casamentos (os do pedido e os que o pedido do outro dono marcou por causa
 * desta pessoa) e o site volta ao ar. Não manda e-mail (484(12)).
 */
@Injectable()
export class CancelAccountDeletion {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(ACCOUNT_DELETION_STORE) private readonly store: AccountDeletionStore,
  ) {}

  async execute({
    session,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId' | 'authenticatedAt'>;
    now: Date;
  }): Promise<void> {
    requireRecentSession({ session, now });
    const { userId } = session;
    await this.transaction.run(async () => {
      const canceled = await this.store.cancel({ userId, now });
      if (canceled.result === 'none') throw new NoAccountDeletionError();
      await this.store.log({ action: 'user.deletion_canceled', userId, data: null, now });
    });
  }
}
