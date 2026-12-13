import type { Job } from 'bullmq';
import type { ReconcilePayments } from '@/modules/billing/application/payments/reconcile-payments.use-case';
import type { ReconcilePayouts } from '@/modules/billing/application/payouts/payout-transfers.use-cases';
import {
  PAYMENT_RECONCILIATION_DAILY_SCHEDULER_ID,
  PAYMENT_RECONCILIATION_PENDING_SCHEDULER_ID,
  PaymentReconciliationProcessor,
} from './payment-reconciliation.job';

describe('PaymentReconciliationProcessor (Publicar e pagar RN11; decisão 515(3))', () => {
  async function run({ name, stopped }: { name: string; stopped?: boolean }) {
    const tally = { checked: 0, changed: 0, alerts: 0, errors: 0, stopped };
    const reconcile = {
      pending: jest.fn().mockResolvedValue(tally),
      daily: jest.fn().mockResolvedValue(tally),
      webhooks: jest.fn().mockResolvedValue({ ...tally, stopped: undefined }),
    };
    const payouts = { execute: jest.fn().mockResolvedValue({ stopped }) };
    await new PaymentReconciliationProcessor(
      reconcile as unknown as ReconcilePayments,
      payouts as unknown as ReconcilePayouts,
    ).process({ name } as Job);
    return { reconcile, payouts };
  }

  it.each([
    [undefined, 1],
    [true, 0],
  ])(
    'a cada 10 minutos, com a rodada parada em %s, consulta a fila de webhooks %s vez',
    async (stopped, times) => {
      const { reconcile, payouts } = await run({
        name: PAYMENT_RECONCILIATION_PENDING_SCHEDULER_ID,
        stopped,
      });
      expect(reconcile.pending).toHaveBeenCalledTimes(1);
      expect(reconcile.webhooks).toHaveBeenCalledTimes(times);
      expect(payouts.execute).not.toHaveBeenCalled();
    },
  );

  it.each([
    [undefined, false],
    [true, true],
  ])(
    'na diária, os repasses vêm antes, e a rodada parada (%s) chega aos pagos',
    async (stopped, gatewayStopped) => {
      const { reconcile, payouts } = await run({
        name: PAYMENT_RECONCILIATION_DAILY_SCHEDULER_ID,
        stopped,
      });
      expect(payouts.execute).toHaveBeenCalledTimes(1);
      expect(reconcile.daily).toHaveBeenCalledWith({
        now: expect.any(Date) as Date,
        gatewayStopped,
      });
      expect(reconcile.webhooks).not.toHaveBeenCalled();
    },
  );
});
