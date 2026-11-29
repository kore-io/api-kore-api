import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/shared/database/prisma.service';

/** Leitura pública (sem sessão): as configurações da indicação não têm RLS de casamento. */
@Injectable()
export class PrismaPublicPricingReader {
  constructor(private readonly prisma: PrismaService) {}

  /** Lê a cada pedido: a troca do Admin vale sem nada para invalidar no servidor. */
  async referralPercents(): Promise<{
    referralDiscountPercent: number;
    referralCommissionPercent: number;
  }> {
    // Linha única, semeada na migration.
    const settings = await this.prisma.referralSettings.findFirstOrThrow({
      select: { referralDiscountPercent: true, defaultRatePercent: true },
    });
    return {
      referralDiscountPercent: settings.referralDiscountPercent,
      referralCommissionPercent: settings.defaultRatePercent,
    };
  }
}
