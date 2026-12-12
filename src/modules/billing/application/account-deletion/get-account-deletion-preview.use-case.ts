import { Inject, Injectable } from '@nestjs/common';
import {
  accountDeletionEndsOn,
  AccountDeletionNotAllowedError,
} from '@/modules/access/domain/account/account-deletion';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ACCOUNT_DELETION_PREVIEW_READER,
  type AccountDeletionPreviewData,
  type AccountDeletionPreviewReader,
} from '@/modules/billing/application/ports/account-deletion-preview.reader.port';

export interface AccountDeletionPreview extends Omit<AccountDeletionPreviewData, 'platformRole'> {
  /** AAAA-MM-DD: o dia em que o acesso sai (hoje em Brasília + 7). */
  accountDeletionDate: string;
}

/**
 * A prévia da exclusão (Conta RN08): a lista, com as datas, do que sai e do que
 * fica, e a trava que adia o resto. Não recusa nada; o dado de outra pessoa só
 * chega como o booleano `otherOwnerRequested`.
 */
@Injectable()
export class GetAccountDeletionPreview {
  constructor(
    @Inject(ACCOUNT_DELETION_PREVIEW_READER) private readonly reader: AccountDeletionPreviewReader,
  ) {}

  async execute({
    session,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId'>;
    now: Date;
  }): Promise<AccountDeletionPreview> {
    const accountDeletionDate = accountDeletionEndsOn({ now });
    const { platformRole, ...data } = await this.reader.read({ userId: session.userId, now });
    // Admin e suporte saem por processo interno (RN17).
    if (platformRole !== 'none') throw new AccountDeletionNotAllowedError();
    return {
      accountDeletionDate,
      ...data,
      // A data da conta, onde o casamento não tem outra (a do casal que já pediu).
      weddings: data.weddings.map((wedding) =>
        wedding.outcome === 'deleted'
          ? { ...wedding, deletionDate: wedding.deletionDate ?? accountDeletionDate }
          : wedding,
      ),
    };
  }
}
