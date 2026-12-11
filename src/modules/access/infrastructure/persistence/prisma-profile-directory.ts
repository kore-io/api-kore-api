import { Injectable } from '@nestjs/common';
import type { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/shared/database/prisma.service';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  AccountOverview,
  MembershipSummary,
  ProfileDirectory,
} from '@/modules/access/application/ports/profile-directory.port';
import type { ProfileKind } from '@/modules/access/domain/sessions/authenticated-session';
import {
  coupleNames,
  type InvitationPartner,
} from '@/modules/access/domain/invitations/invitation-acceptance';
import { profilesOf } from '@/modules/access/domain/profiles/profiles';
import { DEFAULT_TIMEZONE } from '@/shared/kernel/time/local-date';
import { liveWeddingField } from './live-wedding-field';
import { WEDDING_LIFECYCLE_SELECT, deletionHoldsOf, weddingLifecycle } from './wedding-lifecycle';

/**
 * Perfis e vínculos da pessoa, lidos com a RLS como ela (a própria pessoa vê os
 * próprios vínculos). Na requisição autenticada, pela transação dela; no login
 * (rota pública), numa transação curta com o app.user_id da conta que acabou
 * de entrar.
 */
@Injectable()
export class PrismaProfileDirectory implements ProfileDirectory {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantTransaction,
  ) {}

  async listProfiles({ userId }: { userId: string }): Promise<ProfileKind[]> {
    return (await this.overview({ userId })).profiles;
  }

  overview({ userId }: { userId: string }): Promise<AccountOverview> {
    const current = this.tenant.optionalClient();
    if (current) return this.read({ tx: current, userId });
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;
      return this.read({ tx, userId });
    });
  }

  private async read({
    tx,
    userId,
  }: {
    tx: Prisma.TransactionClient;
    userId: string;
  }): Promise<AccountOverview> {
    const [memberships, referrer] = await Promise.all([
      tx.membership.findMany({
        where: { userId, removedAt: null, wedding: { status: { not: 'purged' } } },
        orderBy: { createdAt: 'asc' },
        select: {
          role: true,
          wedding: {
            select: {
              id: true,
              eventDate: true,
              city: true,
              state: true,
              timezone: true,
              ...WEDDING_LIFECYCLE_SELECT,
              partners: { select: { slot: true, displayName: true, title: true, userId: true } },
            },
          },
        },
      }),
      tx.referrer.findUnique({
        where: { userId },
        select: {
          id: true,
          kind: true,
          status: true,
          referralCode: true,
          planner: { select: { creditName: true } },
        },
      }),
    ]);
    const holds = await deletionHoldsOf({
      client: tx,
      weddingIds: memberships.map(({ wedding }) => wedding.id),
    });
    const summaries: MembershipSummary[] = memberships.map(({ role, wedding }) => ({
      weddingId: wedding.id,
      role,
      weddingName: coupleNames({ partners: wedding.partners as InvitationPartner[] }),
      eventDate: wedding.eventDate,
      city: liveWeddingField({ value: wedding.city, field: 'city' }),
      state: liveWeddingField({ value: wedding.state, field: 'state' }),
      // Só o expurgado fica sem fuso (chk_weddings_tombstone), e ele não entra aqui.
      timezone: wedding.timezone ?? DEFAULT_TIMEZONE,
      lifecycle: weddingLifecycle({ wedding, deletionHold: holds.get(wedding.id) ?? null }),
    }));
    const profiles = profilesOf({
      ownsActiveWedding: summaries.some((membership) => membership.role === 'owner'),
      referrer,
    });
    return {
      memberships: summaries,
      profiles,
      planner:
        profiles.includes('planner') && referrer?.planner
          ? {
              organization: referrer.planner.creditName ?? '',
              weddingsCount: summaries.filter((membership) => membership.role === 'collaborator')
                .length,
            }
          : null,
      referrer: referrer
        ? {
            kind: referrer.kind,
            referralCode: referrer.referralCode,
            balanceCents:
              referrer.kind === 'seller'
                ? await this.sellerBalanceCents({ tx, referrerId: referrer.id })
                : null,
          }
        : null,
    };
  }

  /**
   * O saldo do vendedor (Conta RN08; 484(7)): disponível, aguardando e ajustes, que a tela de
   * excluir mostra como saldo guardado. O vendedor não tem Dados para receber na /conta.
   */
  private async sellerBalanceCents({
    tx,
    referrerId,
  }: {
    tx: Prisma.TransactionClient;
    referrerId: string;
  }): Promise<number> {
    const [commissions, adjustments] = await Promise.all([
      tx.commission.aggregate({
        where: { referrerId, status: { in: ['available', 'pending'] }, payoutId: null },
        _sum: { amountCents: true },
      }),
      tx.commissionAdjustment.aggregate({
        where: { referrerId, payoutId: null },
        _sum: { amountCents: true },
      }),
    ]);
    return (commissions._sum.amountCents ?? 0) + (adjustments._sum.amountCents ?? 0);
  }
}
