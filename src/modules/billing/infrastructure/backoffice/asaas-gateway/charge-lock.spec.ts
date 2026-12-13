import type Redis from 'ioredis';
import { GatewayUnavailableError } from '@/modules/billing/application/ports/payment-gateway.port';
import { RedisChargeLock } from './charge-lock';

describe('RedisChargeLock (Publicar e pagar RN03)', () => {
  it('sem o Redis, não cobra', async () => {
    const redis = { set: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
    const lock = new RedisChargeLock(redis as unknown as Redis, { appEnv: 'test' });
    await expect(lock.acquire({ reference: 'pay-1' })).rejects.toThrow(GatewayUnavailableError);
  });
});
