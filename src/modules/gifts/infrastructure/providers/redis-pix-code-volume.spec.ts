import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import type { AppConfigService } from '@/shared/config/app-config.service';
import type { PixCodeFloodJob } from '../jobs/pix-code-flood.queue';
import { RedisPixCodeVolume } from './redis-pix-code-volume';

/** Um Redis de memória só com o que a conta usa. */
function fakeRedis() {
  const values = new Map<string, string>();
  const expiring = new Set<string>();
  return {
    values,
    expiring,
    multi() {
      const replies: [null, number][] = [];
      const chain = {
        incr(key: string) {
          const next = Number(values.get(key) ?? 0) + 1;
          values.set(key, String(next));
          replies.push([null, next]);
          return chain;
        },
        expire(key: string) {
          expiring.add(key);
          replies.push([null, 1]);
          return chain;
        },
        exec: () => Promise.resolve(replies),
      };
      return chain;
    },
    set(key: string, value: string) {
      if (values.has(key)) return Promise.resolve(null);
      values.set(key, value);
      return Promise.resolve('OK');
    },
    del(key: string) {
      values.delete(key);
      return Promise.resolve(1);
    },
  };
}

function volume() {
  const redis = fakeRedis();
  const add = jest.fn().mockResolvedValue(undefined);
  const subject = new RedisPixCodeVolume(
    redis as unknown as Redis,
    { add } as unknown as Queue<PixCodeFloodJob>,
    { get: () => 'test' } as unknown as AppConfigService,
  );
  return { subject, redis, add };
}

const NOW = new Date('2027-05-15T03:30:00Z');
const key = (day: string) => `kore:test:pix_code:w:${day}`;

describe('A conta dos códigos Pix por dia (Presentes no site RN08)', () => {
  it('RN08 - o dia é o do fuso do casamento, e a chave vence', async () => {
    const { subject, redis } = volume();

    await subject.count({ weddingId: 'w', timezone: 'America/Sao_Paulo', now: NOW });
    await subject.count({ weddingId: 'w', timezone: 'America/Rio_Branco', now: NOW });

    expect(redis.values.get(key('2027-05-15'))).toBe('1');
    expect(redis.values.get(key('2027-05-14'))).toBe('1');
    expect([...redis.expiring].sort()).toEqual([key('2027-05-14'), key('2027-05-15')]);
  });

  it('RN08 - acima de 300 pede o alerta uma vez no dia, com novas tentativas; no dia seguinte, outra', async () => {
    const { subject, redis, add } = volume();
    redis.values.set(key('2027-05-15'), '299');
    redis.values.set(key('2027-05-16'), '300');
    const count = (now: Date) =>
      subject.count({ weddingId: 'w', timezone: 'America/Sao_Paulo', now });

    await count(NOW);
    expect(add).not.toHaveBeenCalled();
    await count(NOW);
    await count(NOW);
    await count(new Date('2027-05-16T03:30:00Z'));

    expect(add.mock.calls).toEqual([
      [
        'open',
        { weddingId: 'w', day: '2027-05-15', codes: 301 },
        expect.objectContaining({ attempts: 5, removeOnComplete: true }),
      ],
      ['open', { weddingId: 'w', day: '2027-05-16', codes: 301 }, expect.anything()],
    ]);
  });

  it('RN08 - se a fila recusar, o próximo código do dia pede de novo, e o código sai igual', async () => {
    const { subject, redis, add } = volume();
    redis.values.set(key('2027-05-15'), '300');
    add.mockRejectedValueOnce(new Error('fila fora'));
    const count = () => subject.count({ weddingId: 'w', timezone: 'America/Sao_Paulo', now: NOW });

    await expect(count()).resolves.toBeUndefined();
    await count();

    expect(add).toHaveBeenCalledTimes(2);
  });
});
