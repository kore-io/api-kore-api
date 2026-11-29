import type { PrismaPublicPricingReader } from '@/modules/billing/infrastructure/persistence/prisma-public-pricing.reader';
import { PricingController } from './pricing.controller';

describe('PricingController (Preço e cotação RN07)', () => {
  it('RN07 e decisão 373 - a comissão padrão é lida a cada pedido: a troca do Admin reflete, e 0 sai 0', async () => {
    const referralPercents = jest
      .fn()
      .mockResolvedValueOnce({ referralDiscountPercent: 10, referralCommissionPercent: 20 })
      .mockResolvedValueOnce({ referralDiscountPercent: 10, referralCommissionPercent: 0 });
    const controller = new PricingController({
      referralPercents,
    } as unknown as PrismaPublicPricingReader);

    await expect(controller.pricing()).resolves.toMatchObject({ referralCommissionPercent: 20 });
    await expect(controller.pricing()).resolves.toMatchObject({ referralCommissionPercent: 0 });
  });
});
