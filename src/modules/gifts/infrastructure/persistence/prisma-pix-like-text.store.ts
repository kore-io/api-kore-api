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
  }: {
    weddingId: string;
    userId: string;
  }): Promise<PixLikeTextContext> {
    const tx = this.tenant.client();
    const [user, wedding] = await Promise.all([
      tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { name: true, accessEmailChangedAt: true },
      }),
      tx.wedding.findUniqueOrThrow({ where: { id: weddingId }, select: { slug: true } }),
    ]);
    return {
      accessEmailChangedAt: user.accessEmailChangedAt,
      actorFirstName: user.name?.trim().split(/\s+/)[0] || null,
      slug: wedding.slug,
    };
  }
}
