import type { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import type { GatewayCharge } from '@/modules/billing/application/ports/payment-gateway.port';
import type { PaymentLedger } from '@/modules/billing/application/ports/payment-ledger.port';
import { SyncPaymentWithGateway } from './sync-payment.use-case';

describe('SyncPaymentWithGateway (decisões 511(3) e 513)', () => {
  it.each(['under_review', 'unknown'] as const)(
    '%s não muda o pagamento, pendente ou pago',
    async (chargeStatus) => {
      for (const status of ['pending', 'paid']) {
        // Só a trava existe: qualquer escrita quebraria o teste.
        const ledger = { lock: jest.fn().mockResolvedValue({ wedding: {}, payment: { status } }) };
        const unused = {} as never;
        const sync = new SyncPaymentWithGateway(
          { run: (work: () => Promise<unknown>) => work() } as unknown as BackofficeTransaction,
          ledger as unknown as PaymentLedger,
          unused,
          unused,
          unused,
          unused,
          unused,
        );
        const charge = { gatewayPaymentId: 'gw-1', status: chargeStatus } as GatewayCharge;
        expect(await sync.execute({ paymentId: 'p1', charge, now: new Date() })).toBe('unchanged');
      }
    },
  );
});
