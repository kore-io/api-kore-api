import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/shared/database/prisma.service';
import type { ReferralDirectory } from '@/modules/access/application/ports/referral-directory.port';
import type { ReferrerRecord } from '@/modules/access/domain/profiles/referral';
import { isReferralCodeFormat } from '@/modules/access/domain/profiles/referral';

/** Leitura pública (sem sessão): indicadores e configurações não têm RLS de casamento. */
@Injectable()
export class PrismaReferralDirectory implements ReferralDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async findByCode({ code }: { code: string }): Promise<ReferrerRecord | null> {
    // Fora do formato não existe, e não vai ao banco (decisão 394).
    if (!isReferralCodeFormat({ code })) return null;
    const referrer = await this.prisma.referrer.findUnique({
      where: { referralCode: code },
      select: {
        id: true,
        userId: true,
        referralCode: true,
        kind: true,
        status: true,
        referralDiscountEnabled: true,
        user: { select: { name: true, status: true } },
        planner: { select: { creditName: true } },
      },
    });
    if (!referrer) return null;
    return {
      referrerId: referrer.id,
      userId: referrer.userId,
      referralCode: referrer.referralCode,
      kind: referrer.kind,
      status: referrer.status,
      accountStatus: referrer.user.status,
      // Contratos de leitura por tela: Planner.creditName, ou o nome do vendedor.
      displayName:
        referrer.kind === 'planner' ? (referrer.planner?.creditName ?? null) : referrer.user.name,
      referralDiscountEnabled: referrer.referralDiscountEnabled,
    };
  }

  async referralDiscountPercent(): Promise<number> {
    // Linha única, semeada na migration.
    const settings = await this.prisma.referralSettings.findFirstOrThrow({
      select: { referralDiscountPercent: true },
    });
    return settings.referralDiscountPercent;
  }
}
