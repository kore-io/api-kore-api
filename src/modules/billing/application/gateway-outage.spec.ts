import {
  GatewayRateLimitedError,
  GatewayRefusedError,
  GatewayUnavailableError,
} from '@/modules/billing/application/ports/payment-gateway.port';
import { countGatewayFailure, type GatewayRound } from './gateway-outage';

describe('countGatewayFailure (decisão 515(3))', () => {
  const silent = () => new GatewayUnavailableError();
  const after = (errors: Error[]) => {
    const round: GatewayRound = {};
    for (const error of errors) countGatewayFailure({ round, error });
    return round;
  };
  const four = [silent(), silent(), silent(), silent()];

  it('para na quinta falha seguida, não na quarta', () => {
    expect(after(four)).toEqual({ unanswered: 4 });
    expect(after([...four, silent()])).toEqual({ unanswered: 5, stopped: true });
  });

  it('sem cota, para na primeira', () => {
    expect(after([new GatewayRateLimitedError()]).stopped).toBe(true);
  });

  it.each([
    ['o erro do próprio Kore', new Error('banco')],
    ['a recusa do gateway', new GatewayRefusedError([])],
  ])('%s no meio recomeça a contagem', (_, error) => {
    expect(after([...four, error, ...four])).toEqual({ unanswered: 4 });
  });
});
