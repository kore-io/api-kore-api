import type { Request } from 'express';

/**
 * O endereço que o rate limit conta: o IP do cliente ou, sem um IP válido
 * (decisão 452), o do socket. Só para o limite: nos logs, sem IP é sem IP.
 */
export function rateLimitIp(request: Pick<Request, 'ip' | 'socket'>): string {
  return request.ip ?? request.socket.remoteAddress ?? 'unknown';
}
