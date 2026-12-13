import type { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import {
  GatewayRateLimitedError,
  GatewayUnavailableError,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import type { PayoutLedger } from '@/modules/billing/application/ports/payout-ledger.port';
import { ReconcilePayouts, type SyncPayout } from './payout-transfers.use-cases';

describe('ReconcilePayouts (Repasse, casos de borda; decisão 515(3))', () => {
  async function run(firstError: Error) {
    const getPixTransfer = jest
      .fn()
      .mockRejectedValueOnce(firstError)
      .mockResolvedValue({ status: 'paid' });
    const reconcile = new ReconcilePayouts(
      { run: (work: () => Promise<unknown>) => work() } as unknown as BackofficeTransaction,
      {
        processingPayoutIds: jest.fn().mockResolvedValue(['r1', 'r2']),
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
    expect(getPixTransfer).toHaveBeenCalledTimes(2);
    expect(tally.paid).toBe(1);
    expect(tally.stopped).toBeUndefined();
  });
});
