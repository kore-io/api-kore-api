import type { Socket } from 'node:net';
import { rateLimitIp } from './rate-limit-ip';

describe('rateLimitIp (decisão 452)', () => {
  const socket = (remoteAddress?: string) => ({ remoteAddress }) as Socket;

  it.each([
    ['o IP do cliente', '200.1.2.3', '10.0.0.1', '200.1.2.3'],
    ['sem IP válido, o do socket', undefined, '10.0.0.1', '10.0.0.1'],
    ['sem os dois (conexão já fechada), unknown', undefined, undefined, 'unknown'],
  ])('dado %s, então conta por ele', (_, ip, remoteAddress, expected) => {
    expect(rateLimitIp({ ip, socket: socket(remoteAddress) })).toBe(expected);
  });
});
