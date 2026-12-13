import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { GatewayUnavailableError } from '@/modules/billing/application/ports/payment-gateway.port';

/**
 * Mais que a soma dos prazos das chamadas feitas com a trava. Também é a
 * espera antes de cobrar de novo depois de uma criação sem resposta.
 */
export const CHARGE_LOCK_MS = 90_000;

export interface ChargeLock {
  /** Nulo: outro pedido está criando a mesma cobrança. */
  acquire(input: { reference: string }): Promise<{ release: () => Promise<void> } | null>;
}

const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

/**
 * Uma criação por vez para cada referência, entre a API e o worker. O Asaas
 * não tem chave de idempotência: dois pedidos juntos criariam duas cobranças.
 * Sem o Redis, não cobra.
 */
export class RedisChargeLock implements ChargeLock {
  constructor(
    private readonly redis: Redis,
    private readonly options: { appEnv: string },
  ) {}

  async acquire({ reference }: { reference: string }) {
    const key = `kore:${this.options.appEnv}:asaas_charge:${reference}`;
    const token = randomUUID();
    let reply: string | null;
    try {
      reply = await this.redis.set(key, token, 'PX', CHARGE_LOCK_MS, 'NX');
    } catch {
      throw new GatewayUnavailableError();
    }
    if (reply !== 'OK') return null;
    return {
      release: async () => {
        // Sem soltar, a trava vence sozinha.
        await this.redis.eval(RELEASE, 1, key, token).catch(() => undefined);
      },
    };
  }
}
