import type { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import {
  GatewayRateLimitedError,
  GatewayRefusedError,
  GatewayUnavailableError,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import type { PayoutLedger } from '@/modules/billing/application/ports/payout-ledger.port';
import { ReconcilePayouts, type SyncPayout } from './payout-transfers.use-cases';

describe('ReconcilePayouts (Repasse, casos de borda; decisão 515(3))', () => {
  async function run(...errors: (Error | null)[]) {
    const getPixTransfer = jest.fn().mockResolvedValue({ status: 'paid' });
    for (const error of errors)
      if (error) getPixTransfer.mockRejectedValueOnce(error);
      else getPixTransfer.mockResolvedValueOnce({ status: 'paid' });
    const reconcile = new ReconcilePayouts(
      { run: (work: () => Promise<unknown>) => work() } as unknown as BackofficeTransaction,
      {
        processingPayoutIds: jest.fn().mockResolvedValue(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']),
        lock: jest.fn().mockResolvedValue({ status: 'processing', externalRef: 'ref' }),
      } as unknown as PayoutLedger,
      { getPixTransfer } as unknown as PaymentGateway,
      { execute: jest.fn().mockResolvedValue('paid') } as unknown as SyncPayout,
    );
    return { tally: await reconcile.execute({ now: new Date() }), getPixTransfer };
  }

  it('sem cota, para no primeiro e diz que parou', async () => {
    const { tally, getPixTransfer } = await run(new GatewayRateLimitedError());
    expect(getPixTransfer).toHaveBeenCalledTimes(1);
    expect(tally).toMatchObject({ paid: 0, stopped: true });
  });

  it('sem resposta num repasse, os outros seguem', async () => {
    const { tally, getPixTransfer } = await run(new GatewayUnavailableError());
    expect(getPixTransfer).toHaveBeenCalledTimes(6);
    expect(tally.paid).toBe(5);
    expect(tally.stopped).toBeUndefined();
  });

  it('sem resposta em cinco seguidos, para', async () => {
    const down = Array.from({ length: 5 }, () => new GatewayUnavailableError());
    const { tally, getPixTransfer } = await run(...down);
    expect(getPixTransfer).toHaveBeenCalledTimes(5);
    expect(tally).toMatchObject({ paid: 0, stopped: true });
  });

  it('falhas isoladas que somam cinco não param', async () => {
    const down = () => new GatewayUnavailableError();
    const { tally, getPixTransfer } = await run(down(), down(), down(), null, down(), down());
    expect(getPixTransfer).toHaveBeenCalledTimes(6);
    expect(tally.paid).toBe(1);
    expect(tally.stopped).toBeUndefined();
  });

  it('a recusa é resposta: não conta como gateway fora', async () => {
    const refused = Array.from({ length: 5 }, () => new GatewayRefusedError([]));
    const { tally } = await run(...refused);
    expect(tally.paid).toBe(1);
    expect(tally.stopped).toBeUndefined();
  });
});
