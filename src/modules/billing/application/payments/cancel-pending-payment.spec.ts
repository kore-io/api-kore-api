import type {
  GatewayCharge,
  PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import { CancelPendingPayment } from './cancel-pending-payment';
import type { SyncPaymentWithGateway } from './sync-payment.use-case';

describe('CancelPendingPayment (Publicar e pagar RN07)', () => {
  const now = new Date('2026-08-11T18:30:00Z');

  it.each([
    ['canceled', 'canceled', 1],
    // Já paga e fora da consulta: cancelar liberaria um segundo Pix.
    ['already_paid', 'unchanged', 0],
  ] as const)(
    'RN07 - a cobrança some da consulta e o gateway diz %s: %s',
    async (result, expected, syncs) => {
      const charge = { gatewayPaymentId: 'gw-1', status: 'pending' } as GatewayCharge;
      const sync = { execute: jest.fn().mockResolvedValue('canceled') };
      const cancel = new CancelPendingPayment(
        {
          getCharge: jest.fn().mockResolvedValueOnce(charge).mockResolvedValueOnce(null),
          cancelCharge: jest.fn().mockResolvedValue({ result }),
        } as unknown as PaymentGateway,
        sync as unknown as SyncPaymentWithGateway,
      );
      expect(await cancel.execute({ paymentId: 'p1', reason: 'replaced', now })).toBe(expected);
      expect(sync.execute).toHaveBeenCalledTimes(syncs);
    },
  );
});
