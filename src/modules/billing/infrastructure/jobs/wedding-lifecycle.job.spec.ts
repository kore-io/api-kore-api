import type { AdvanceWeddingLifecycle } from '@/modules/billing/application/wedding-lifecycle/advance-wedding-lifecycle.use-case';
import type { PurgeRetainedWeddings } from '@/modules/billing/application/wedding-lifecycle/purge-retained-weddings.use-case';
import type { CreateClosingPayouts } from '@/modules/billing/application/payouts/create-closing-payouts.use-case';
import type { ReleaseCommissions } from '@/modules/billing/application/payouts/release-commissions.use-case';
import { WeddingLifecycleProcessor } from './wedding-lifecycle.job';

describe('WeddingLifecycleProcessor (Comissões RN02; Conta RN15; Retenção RN02)', () => {
  const tally = { grace: 0, expired: 0, notices: 0, errors: 0 };

  function build(release: jest.Mock) {
    const closing = jest
      .fn()
      .mockResolvedValue({ created: 0, writtenOff: 0, checking: 0, noPixKey: 0, failed: 0 });
    const retention = jest.fn().mockResolvedValue({ notices: 0, purged: 0, failed: 0 });
    const processor = new WeddingLifecycleProcessor(
      { execute: jest.fn().mockResolvedValue(tally) } as unknown as AdvanceWeddingLifecycle,
      { execute: release } as unknown as ReleaseCommissions,
      { execute: closing } as unknown as CreateClosingPayouts,
      { execute: retention } as unknown as PurgeRetainedWeddings,
    );
    return { processor, closing, retention };
  }

  it('a liberação que falha não para o encerramento nem a retenção, e o job falha no fim', async () => {
    const { processor, closing, retention } = build(
      jest.fn().mockRejectedValue(new Error('P2028')),
    );
    await expect(processor.process()).rejects.toThrow('P2028');
    expect(closing).toHaveBeenCalledTimes(1);
    expect(retention).toHaveBeenCalledTimes(1);
  });

  it('com tudo certo, devolve a contagem do ciclo de vida', async () => {
    const { processor } = build(jest.fn().mockResolvedValue({ released: 2 }));
    await expect(processor.process()).resolves.toEqual(tally);
  });
});
