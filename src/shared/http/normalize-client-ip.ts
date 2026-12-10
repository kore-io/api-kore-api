import type { NextFunction, Request, Response } from 'express';
import { isIP } from 'node:net';

/**
 * Deixa o `request.ip` só com um IP, ou `undefined`, na entrada, para quem o lê
 * depois. Com `trust proxy` numérico, o Express entrega o X-Forwarded-For como
 * veio, e o `inet` do Postgres recusava o que não é IP, com 500 (decisão 452).
 * Antes, sai a zona do IPv6 (fe80::1%eth0; decisão 450(1)).
 */
export function normalizeClientIp(request: Request, _response: Response, next: NextFunction): void {
  const received = request.ip;
  const [address] = (received ?? '').split('%');
  const ip = isIP(address) ? address : undefined;
  if (ip !== received) {
    // O `ip` do Express é um getter do protótipo: a propriedade da requisição o cobre.
    Object.defineProperty(request, 'ip', { value: ip, enumerable: true });
  }
  next();
}
