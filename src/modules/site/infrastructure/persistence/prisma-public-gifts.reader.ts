import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/shared/database/prisma.service';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  PublicGiftList,
  PublicGiftsReader,
} from '@/modules/site/application/ports/public-gifts-reader.port';

@Injectable()
export class PrismaPublicGiftsReader implements PublicGiftsReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantTransaction,
  ) {}

  /** Pela site_gift_list (SECURITY DEFINER): o visitante não tem vínculo. */
  async forSite({ weddingId, now }: { weddingId: string; now: Date }) {
    const [row] = await this.prisma.$queryRaw<[{ list: PublicGiftList | null }]>`
      SELECT site_gift_list(${weddingId}::uuid, ${now}::timestamptz) AS list`;
    return row?.list ?? null;
  }

  async forPreview({
    weddingId,
    now,
  }: {
    weddingId: string;
    now: Date;
  }): Promise<PublicGiftList | null> {
    const tx = this.tenant.client();
    const section = await tx.section.findUnique({
      where: { weddingId_type: { weddingId, type: 'gifts' } },
      select: { enabled: true, title: true },
    });
    if (!section) return null;
    // A colaboradora não lê as linhas da chave: a função mostra só se há uma em vigor.
    const key = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM member_pix_key_view(${weddingId}::uuid, ${now}::timestamptz)
      WHERE key_masked IS NOT NULL`;
    const hasKey = key.length > 0;
    if (!section.enabled || !hasKey) return { ...section, hasKey, items: [] };
    const gifts = await tx.gift.findMany({
      where: { weddingId, deletedAt: null, closedAt: null },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
    const images = await tx.siteImage.findMany({
      where: {
        weddingId,
        status: 'ready',
        id: { in: gifts.flatMap((gift) => (gift.imageId ? [gift.imageId] : [])) },
      },
      select: { id: true, storageKey: true, thumbKey: true, width: true, height: true },
    });
    const ready = new Map(images.map((image) => [image.id, image]));
    return {
      ...section,
      hasKey,
      items: gifts.map((gift) => {
        const image = gift.imageId ? ready.get(gift.imageId) : undefined;
        return {
          id: gift.id,
          kind: gift.kind,
          title: gift.title,
          description: gift.description,
          amountCents: gift.amountCents,
          suggestedAmountsCents: gift.kind === 'fund' ? gift.suggestedAmountsCents : null,
          // `ready` sempre tem as versões e as medidas (chk_site_images_ready).
          image: image
            ? {
                storageKey: image.storageKey,
                thumbKey: image.thumbKey ?? image.storageKey,
                width: image.width ?? 0,
                height: image.height ?? 0,
              }
            : null,
        };
      }),
    };
  }
}
