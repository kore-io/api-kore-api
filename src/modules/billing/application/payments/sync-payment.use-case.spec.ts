import type { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import type { GatewayCharge } from '@/modules/billing/application/ports/payment-gateway.port';
import type { PaymentLedger } from '@/modules/billing/application/ports/payment-ledger.port';
import { SyncPaymentWithGateway } from './sync-payment.use-case';

describe('SyncPaymentWithGateway (decisões 511(3), 513 e 516(2))', () => {
  const now = new Date('2026-12-13T12:00:00Z');
  const since = new Date('2026-12-12T12:00:00Z');

  /** Só a trava e a marca da análise existem: qualquer outra escrita quebraria o teste. */
  async function run(
    chargeStatus: string,
    payment: { status: string; underReviewAt: Date | null },
  ) {
    const ledger = {
      lock: jest.fn().mockResolvedValue({ wedding: {}, payment }),
      setUnderReview: jest.fn(),
      recordInstallments: jest.fn(),
      resolveLateInstallments: jest.fn(),
    };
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
    const charge = {
      gatewayPaymentId: 'gw-1',
      status: chargeStatus,
      installments: [],
    } as unknown as GatewayCharge;
    expect(await sync.execute({ paymentId: 'p1', charge, now })).toBe('unchanged');
    return ledger.setUnderReview.mock.calls.map(([input]) => input as unknown);
  }

  it.each([
    ['under_review', null, [{ paymentId: 'p1', since: now }]],
    ['under_review', since, []],
    ['pending', since, [{ paymentId: 'p1', since: null }]],
    ['overdue', since, [{ paymentId: 'p1', since: null }]],
    ['pending', null, []],
    // O estado desconhecido não diz que a análise acabou.
    ['unknown', since, []],
    ['unknown', null, []],
  ] as const)('%s no pendente, com a análise em %s, grava %j', async (status, marked, writes) => {
    expect(await run(status, { status: 'pending', underReviewAt: marked })).toEqual(writes);
  });

  it.each(['under_review', 'pending', 'overdue', 'unknown'])(
    '%s não muda o pagamento já pago',
    async (status) => {
      expect(await run(status, { status: 'paid', underReviewAt: null })).toEqual([]);
    },
  );
});
