import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { SessionExpiredError } from '@/modules/access/domain/access.errors';
import {
  AccountDeletionNotAllowedError,
  AccountDeletionScheduledError,
  accessEndsAt,
  accountDeletionEndsOn,
  EmailConfirmationMismatchError,
  emailConfirmationMatches,
} from '@/modules/access/domain/account/account-deletion';
import { RecentAccessChangeError } from '@/modules/access/domain/members/recent-access-change';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
import {
  ACCOUNT_DELETION_MAILER,
  type AccountDeletionMailer,
} from '@/modules/billing/application/ports/account-deletion-mailer.port';
import {
  ACCOUNT_DELETION_STORE,
  type AccountDeletionStore,
} from '@/modules/billing/application/ports/account-deletion.store.port';
import {
  REFUND_QUEUE,
  type RefundQueue,
} from '@/modules/billing/application/ports/refund-queue.port';
import { DropPixKeyBySystem } from '@/modules/gifts/application/pix-key/drop-pix-key-by-system.use-case';

/**
 * Pedir a exclusão da conta (Conta RN08, RN09, RN14 e RN17): sessão recente e o
 * e-mail da conta digitado. O pedido nunca é recusado pelas travas de dinheiro
 * (elas adiam o fim, no C3), mas é enquanto o Cancelar de uma troca de e-mail
 * valer (484(3)). A função do banco trava a ordem única (e-mail, Wedding,
 * Referrer, User), marca os casamentos que saem junto e devolve os outros donos.
 * Depois do commit: o Pix pendente desses casamentos cai e os e-mails saem.
 */
@Injectable()
export class RequestAccountDeletion {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(ACCOUNT_DELETION_STORE) private readonly store: AccountDeletionStore,
    @Inject(REFUND_QUEUE) private readonly queue: RefundQueue,
    @Inject(ACCOUNT_DELETION_MAILER) private readonly mailer: AccountDeletionMailer,
    private readonly pixKeys: DropPixKeyBySystem,
  ) {}

  async execute({
    session,
    email,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId' | 'authenticatedAt'>;
    email: string;
    now: Date;
  }): Promise<{ accessEndsAt: Date }> {
    requireRecentSession({ session, now });
    const { userId } = session;
    return this.transaction.run(async () => {
      const account = await this.store.account({ userId });
      if (account.platformRole !== 'none') throw new AccountDeletionNotAllowedError();
      if (!emailConfirmationMatches({ typed: email, email: account.email }))
        throw new EmailConfirmationMismatchError();

      const requested = await this.store.request({
        id: uuidV7({ now: now.getTime() }),
        userId,
        origin: 'self',
        adminUserId: null,
        reason: null,
        receivedOn: null,
        endsOn: accountDeletionEndsOn({ now }),
        now,
      });
      switch (requested.result) {
        case 'scheduled':
          throw new AccountDeletionScheduledError(accessEndsAt({ endsOn: requested.accessEndsOn }));
        case 'recent_access_change':
          throw new RecentAccessChangeError(requested.availableAt);
        case 'not_allowed':
          throw new AccountDeletionNotAllowedError();
        case 'not_found':
          throw new SessionExpiredError();
        case 'ok':
          break;
      }

      const endsAt = accessEndsAt({ endsOn: requested.accessEndsOn });
      await this.store.log({
        action: 'user.deletion_requested',
        userId,
        data: { origin: 'self', accessEndsAt: endsAt.toISOString() },
        now,
      });

      // O pedido da chave Pix do casal cai com a exclusão (Chave Pix do casal RN11) e o
      // Pix pendente cancela depois do commit, por job de id fixo (RN14).
      for (const weddingId of requested.weddingIds)
        await this.pixKeys.execute({ weddingId, reason: 'deletion_scheduled', now });
      for (const paymentId of await this.store.pendingPaymentIds({
        weddingIds: requested.weddingIds,
      }))
        this.transaction.schedule(() =>
          this.queue.enqueueCancel({ paymentId, reason: 'wedding_deletion' }),
        );

      const others = new Map<string, typeof requested.otherOwners>();
      for (const owner of requested.otherOwners)
        others.set(owner.userId, [...(others.get(owner.userId) ?? []), owner]);
      const weddingIds = [
        ...new Set([
          ...requested.weddingIds,
          ...requested.otherOwners.map((owner) => owner.weddingId),
        ]),
      ];
      const names = await this.store.weddingNames({ weddingIds });
      const nameOf = (weddingId: string) => names.get(weddingId) ?? '';
      const people = await this.store.users({ userIds: [userId, ...others.keys()] });
      const person = people.find((user) => user.userId === userId);
      const requesterFirstName = person?.firstName ?? '';

      this.transaction.schedule(() =>
        this.mailer.requested({
          notice: {
            to: account.email,
            firstName: requesterFirstName,
            accessEndsOn: requested.accessEndsOn,
            deletedWeddings: requested.weddingIds.map(nameOf),
          },
        }),
      );
      for (const [otherId, links] of others) {
        const other = people.find((user) => user.userId === otherId);
        if (!other) continue;
        this.transaction.schedule(() =>
          this.mailer.otherOwner({
            notice: {
              to: other.email,
              firstName: other.firstName,
              requesterFirstName,
              accessEndsOn: requested.accessEndsOn,
              // Só o dono que já tinha pedido vê o casamento sair junto: para o que
              // não pediu, o casamento fica com ele.
              deletedWeddings: links
                .filter((link) => link.marked && link.requested)
                .map((link) => nameOf(link.weddingId)),
              keptWeddings: links
                .filter((link) => !(link.marked && link.requested))
                .map((link) => nameOf(link.weddingId)),
            },
          }),
        );
      }
      return { accessEndsAt: endsAt };
    });
  }
}
