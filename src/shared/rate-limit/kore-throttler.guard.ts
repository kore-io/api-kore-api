import { ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { rateLimitIp } from './rate-limit-ip';
import { rateLimitTracker } from './rate-limit-tracker';

/**
 * Limite global simples por IP (ADR do rate limit): a chave é o IP e o nome do
 * limite, não a rota, então as rotas somam no mesmo contador.
 */
@Injectable()
export class KoreThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(request: Record<string, unknown>): Promise<string> {
    return Promise.resolve(rateLimitTracker({ ip: rateLimitIp(request as unknown as Request) }));
  }

  protected override generateKey(_: ExecutionContext, tracker: string, name: string): string {
    return `${name}:${tracker}`;
  }

  // RATE_LIMITED, e não TOO_MANY_REQUESTS, que é o limite por e-mail da RN04 de
  // Login (decisão 142).
  protected override throwThrottlingException(): Promise<void> {
    throw new HttpException(
      { statusCode: 429, error: 'RATE_LIMITED', message: 'Too many requests.' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
