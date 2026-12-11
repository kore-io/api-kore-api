import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { IpFailureLimit } from '@/shared/rate-limit/ip-failure-limit';
import {
  EMAIL_CHANGE_CANCEL_FAILURES_PER_MINUTE,
  EMAIL_CHANGE_CANCEL_THROTTLER,
} from '@/shared/rate-limit/rate-limits';
import {
  EmailChangeCancelError,
  EmailChangeCancelRateLimitedError,
} from '@/modules/access/domain/account/email-change';
import {
  EMAIL_CHANGE_STORE,
  type EmailChangeStore,
} from '@/modules/access/application/ports/email-change-store.port';
import {
  SESSION_TOKENS,
  type SessionTokens,
} from '@/modules/access/application/ports/session-token.port';
import { DropPixKeyBySystem } from '@/modules/gifts/application/pix-key/drop-pix-key-by-system.use-case';
import { IpHasher } from '@/modules/logs/infrastructure/providers/ip-hasher';

export interface CanceledEmailChangeOutcome {
  /** Uma exclusão pedida depois da troca cai junto (D4; defesa extra). */
  deletionCanceled: boolean;
  pixKeyCanceled: boolean;
}

/**
 * O Cancelar do e-mail antigo, sem login (Conta RN03): o token desfaz a troca
 * uma vez. O limite por IP conta só os links que não valem.
 */
@Injectable()
export class CancelEmailChange {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(EMAIL_CHANGE_STORE) private readonly store: EmailChangeStore,
    @Inject(SESSION_TOKENS) private readonly tokens: SessionTokens,
    private readonly pixKeys: DropPixKeyBySystem,
    private readonly failures: IpFailureLimit,
    private readonly ipHasher: IpHasher,
  ) {}

  async execute({
    token,
    ip,
    now,
  }: {
    token: string;
    ip: string;
    now: Date;
  }): Promise<CanceledEmailChangeOutcome> {
    const limit = { throttler: EMAIL_CHANGE_CANCEL_THROTTLER, ip };
    if (await this.failures.isBlocked({ ...limit, limit: EMAIL_CHANGE_CANCEL_FAILURES_PER_MINUTE }))
      throw new EmailChangeCancelRateLimitedError();

    // Fora o ok, a função não desfaz nada; o alerta do endereço ocupado fica.
    const canceled = await this.transaction.run(async () => {
      const result = await this.store.cancel({
        tokenHash: this.tokens.hash({ token }),
        alertId: uuidV7({ now: now.getTime() }),
        now,
      });
      if (result.result !== 'ok') return result;
      for (const key of result.weddingKeys)
        await this.pixKeys.announceCanceled({ ...key, userId: result.userId, now });
      await this.store.log({
        action: 'user.email_change_canceled',
        userId: result.userId,
        data: { reason: 'old_email_link' },
        ipHash: this.ipHasher.hash({ ip }),
        now,
      });
      return result;
    });
    if (canceled.result !== 'ok') {
      if (canceled.result !== 'unavailable') await this.failures.recordFailure(limit);
      throw new EmailChangeCancelError(canceled.result);
    }
    return {
      deletionCanceled: canceled.deletionCanceled,
      pixKeyCanceled: canceled.weddingKeys.length > 0 || canceled.referrerKeyCanceled,
    };
  }
}
