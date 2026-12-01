import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/shared/database/prisma.service';
import type {
  SitePixCodePayload,
  SitePixCodeReader,
} from '@/modules/gifts/application/ports/site-pix-code.reader.port';

/** Pela site_gift_pix_payload (SECURITY DEFINER): o único caminho do site à chave cifrada. */
@Injectable()
export class PrismaSitePixCodeReader implements SitePixCodeReader {
  constructor(private readonly prisma: PrismaService) {}

  async payload({
    slug,
    giftId,
    now,
  }: {
    slug: string;
    giftId: string;
    now: Date;
  }): Promise<SitePixCodePayload | null> {
    const [row] = await this.prisma.$queryRaw<{ payload: SitePixCodePayload | null }[]>`
      SELECT site_gift_pix_payload(${slug}::citext, ${giftId}::uuid,
                                   ${now}::timestamptz) AS payload`;
    return row?.payload ?? null;
  }
}
