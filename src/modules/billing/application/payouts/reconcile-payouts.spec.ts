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

  it('517(3) - aceitos há mais de 24 horas: com a rodada parada, todos ganham o alerta, sem outra consulta', async () => {
    const now = new Date('2026-12-13T07:00:00Z');
    const acceptedAt = {
      r1: new Date('2026-12-12T06:59:59Z'),
      r2: new Date('2026-12-12T07:00:00Z'),
      r3: null,
      r4: new Date('2026-12-01T07:00:00Z'),
    };
    const openFailedAlert = jest.fn();
    const getPixTransfer = jest.fn().mockRejectedValue(new GatewayRateLimitedError());
    const reconcile = new ReconcilePayouts(
      { run: (work: () => Promise<unknown>) => work() } as unknown as BackofficeTransaction,
      {
        processingPayoutIds: jest.fn().mockResolvedValue(Object.keys(acceptedAt)),
        lock: jest.fn(({ payoutId }: { payoutId: keyof typeof acceptedAt }) =>
          Promise.resolve({
            id: payoutId,
            status: 'processing',
            externalRef: payoutId,
            lastError: null,
            transferAcceptedAt: acceptedAt[payoutId],
          }),
        ),
        markStuck: jest.fn(),
        openFailedAlert,
      } as unknown as PayoutLedger,
      { getPixTransfer } as unknown as PaymentGateway,
      {} as SyncPayout,
    );
    expect(await reconcile.execute({ now })).toMatchObject({ stopped: true });
    expect(getPixTransfer).toHaveBeenCalledTimes(1);
    expect(openFailedAlert.mock.calls.map(([input]) => input as unknown)).toEqual([
      { payoutId: 'r1', reason: 'gateway_unavailable' },
      { payoutId: 'r4', reason: 'gateway_unavailable' },
    ]);
  });

  it('517(3) - o repasse concluído pelo webhook com a rodada parada não ganha erro nem alerta', async () => {
    const now = new Date('2026-12-13T07:00:00Z');
    const alertedWith = async (status: string) => {
      const ledger = {
        processingPayoutIds: jest.fn().mockResolvedValue(['r1', 'r2']),
        // O r1 para a rodada. O r2 estava em processamento quando a lista foi lida.
        lock: jest.fn(({ payoutId }: { payoutId: string }) =>
          Promise.resolve({
            id: payoutId,
            status: payoutId === 'r1' ? 'processing' : status,
            externalRef: payoutId,
            lastError: null,
            transferAcceptedAt: payoutId === 'r1' ? null : new Date('2026-12-01T07:00:00Z'),
          }),
        ),
        markStuck: jest.fn(),
        openFailedAlert: jest.fn(),
      };
      await new ReconcilePayouts(
        { run: (work: () => Promise<unknown>) => work() } as unknown as BackofficeTransaction,
        ledger as unknown as PayoutLedger,
        {
          getPixTransfer: jest.fn().mockRejectedValue(new GatewayRateLimitedError()),
        } as unknown as PaymentGateway,
        {} as SyncPayout,
      ).execute({ now });
      return [ledger.markStuck.mock.calls.length, ledger.openFailedAlert.mock.calls.length];
    };
    expect(await alertedWith('processing')).toEqual([1, 1]);
    expect(await alertedWith('paid')).toEqual([0, 0]);
  });

  it('a recusa é resposta: não conta como gateway fora', async () => {
    const refused = Array.from({ length: 5 }, () => new GatewayRefusedError([]));
    const { tally } = await run(...refused);
    expect(tally.paid).toBe(1);
    expect(tally.stopped).toBeUndefined();
  });
});
