import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  PixLikeTextContext,
  PixLikeTextStore,
} from '@/modules/gifts/application/ports/pix-like-text-store.port';

@Injectable()
export class PrismaPixLikeTextStore implements PixLikeTextStore {
  constructor(private readonly tenant: TenantTransaction) {}

  async context({
    weddingId,
    userId,
    now,
  }: {
    weddingId: string;
    userId: string;
    now: Date;
  }): Promise<PixLikeTextContext> {
    const tx = this.tenant.client();
    const [user, wedding, change] = await Promise.all([
      tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { name: true, accessEmailChangedAt: true },
      }),
      tx.wedding.findUniqueOrThrow({ where: { id: weddingId }, select: { slug: true } }),
      // A RLS só mostra a troca da própria pessoa; o mais antigo é o endereço original.
      tx.emailChange.findFirst({
        where: { userId, canceledAt: null, cancelExpiresAt: { gt: now } },
        orderBy: { changedAt: 'asc' },
        select: { oldEmail: true },
      }),
    ]);
    return {
      accessEmailChangedAt: user.accessEmailChangedAt,
      actorFirstName: user.name?.trim().split(/\s+/)[0] || null,
      slug: wedding.slug,
      openOldEmail: change?.oldEmail ?? null,
    };
  }
}
