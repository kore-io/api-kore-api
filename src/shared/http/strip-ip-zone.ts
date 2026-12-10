import type { NextFunction, Request, Response } from 'express';

/**
 * Tira a zona do IPv6 (fe80::1%eth0) do `request.ip`, na entrada, para quem lê
 * o IP depois: o `inet` do Postgres e o `new URL` recusam a zona, e a
 * requisição caía em 500 (decisão 450(1)).
 */
export function stripIpZone(request: Request, _response: Response, next: NextFunction): void {
  const ip = request.ip;
  if (ip?.includes('%')) {
    // O `ip` do Express é um getter do protótipo: a propriedade da requisição o cobre.
    Object.defineProperty(request, 'ip', { value: ip.split('%')[0], enumerable: true });
  }
  next();
}
