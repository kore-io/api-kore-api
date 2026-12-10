import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { InjectThrottlerStorage, type ThrottlerStorage } from '@nestjs/throttler';
import type { Request } from 'express';
import { rateLimitIp } from './rate-limit-ip';
import { rateLimitTracker } from './rate-limit-tracker';
import { PIX_CODES_PER_MINUTE, PIX_CODE_THROTTLER, RATE_LIMIT_WINDOW_MS } from './rate-limits';

/**
 * O limite `pix_code` por IP, no mesmo contador do Redis do throttler global,
 * contado antes de ler qualquer coisa: o 404 conta como o código entregue.
 */
@Injectable()
export class PixCodeRateLimitGuard implements CanActivate {
  constructor(@InjectThrottlerStorage() private readonly storage: ThrottlerStorage) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ip = rateLimitIp(context.switchToHttp().getRequest<Request>());
    const { isBlocked } = await this.storage.increment(
      `${PIX_CODE_THROTTLER}:${rateLimitTracker({ ip })}`,
      RATE_LIMIT_WINDOW_MS,
      PIX_CODES_PER_MINUTE,
      0,
      PIX_CODE_THROTTLER,
    );
    if (isBlocked)
      throw new HttpException(
        { statusCode: 429, error: 'RATE_LIMITED', message: 'Too many requests.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    return true;
  }
}
