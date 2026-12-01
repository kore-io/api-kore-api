import { Injectable } from '@nestjs/common';
import { InjectThrottlerStorage, type ThrottlerStorage } from '@nestjs/throttler';
import { rateLimitTracker } from './rate-limit-tracker';
import {
  GIFT_WITHDRAWALS_PER_MINUTE,
  GIFT_WITHDRAW_THROTTLER,
  RATE_LIMIT_WINDOW_MS,
} from './rate-limits';

/**
 * O limite `gift_withdraw` (Presentes informados RN05), no contador do Redis do
 * throttler global. O grupo só é conhecido depois de conferir o cookie, então o
 * caso de uso pergunta aqui.
 */
@Injectable()
export class GiftWithdrawRateLimit {
  constructor(@InjectThrottlerStorage() private readonly storage: ThrottlerStorage) {}

  async hit({ ip, partyId }: { ip: string; partyId: string }): Promise<{ blocked: boolean }> {
    const { isBlocked } = await this.storage.increment(
      `${GIFT_WITHDRAW_THROTTLER}:${rateLimitTracker({ ip })}:${partyId}`,
      RATE_LIMIT_WINDOW_MS,
      GIFT_WITHDRAWALS_PER_MINUTE,
      0,
      GIFT_WITHDRAW_THROTTLER,
    );
    return { blocked: isBlocked };
  }
}
