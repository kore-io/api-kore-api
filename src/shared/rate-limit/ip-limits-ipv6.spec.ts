import type { ExecutionContext } from '@nestjs/common';
import type Redis from 'ioredis';
import type { AppConfigService } from '@/shared/config/app-config.service';
import { IpFailureLimit } from './ip-failure-limit';
import { PartyLinkFailures } from './party-link-failures';
import { PaymentWebhookRateLimitGuard } from './payment-webhook-rate-limit.guard';
import { SimulatorEventRateLimitGuard } from './simulator-event-rate-limit.guard';

/** Dois endereços da mesma rede /64, um de outra, e o IPv4 mapeado em IPv6. */
const SAME = ['2001:db8:1:2::1', '2001:db8:1:2:ffff:ffff:ffff:ffff'];
const OTHER = '2001:db8:1:3::1';
const MAPPED = ['198.51.100.7', '::ffff:198.51.100.7'];

/** As chaves que o limite usou no Redis. */
function redis() {
  const keys: string[] = [];
  const use = (key: string) => (keys.push(key), chain);
  const chain = {
    incr: use,
    pexpire: () => chain,
    exec: () => Promise.resolve([]),
    multi: () => chain,
    get: (key: string) => (keys.push(key), Promise.resolve(null)),
  };
  return { client: chain as unknown as Redis, keys };
}

const config = { get: () => 'test' } as unknown as AppConfigService;
const clock = { now: () => new Date('2026-10-01T15:00:00Z') };

async function assertByNetwork(keyOf: (ip: string) => Promise<string>) {
  const [a, b, other, v4, mapped] = await Promise.all(
    [...SAME, OTHER, ...MAPPED].map((ip) => keyOf(ip)),
  );
  expect(a).toBe(b);
  expect(a).toContain('2001:db8:1:2::/64');
  expect(other).not.toBe(a);
  expect(mapped).toBe(v4);
}

describe('Os limites por IP contam o IPv6 pela rede /64', () => {
  it.each(['isBlocked', 'recordFailure'] as const)('IpFailureLimit: %s', async (method) => {
    await assertByNetwork(async (ip) => {
      const { client, keys } = redis();
      const limit = new IpFailureLimit(client, clock, config);
      await limit[method]({ throttler: 'referral_lookup', limit: 1, ip });
      return keys[0];
    });
  });

  it.each(['isBlocked', 'recordFailure'] as const)('party_link: %s', async (method) => {
    await assertByNetwork(async (ip) => {
      const { client, keys } = redis();
      await new PartyLinkFailures(client)[method]({ ip });
      return keys[0];
    });
  });

  it.each([
    ['payment_webhook', PaymentWebhookRateLimitGuard],
    ['simulator_event', SimulatorEventRateLimitGuard],
  ] as const)('%s', async (_, Guard) => {
    await assertByNetwork(async (ip) => {
      const increment = jest.fn().mockResolvedValue({ isBlocked: false });
      const context = {
        switchToHttp: () => ({ getRequest: () => ({ ip }) }),
      } as unknown as ExecutionContext;
      await new Guard({ increment }).canActivate(context);
      return (increment.mock.calls[0] as string[])[0];
    });
  });
});
