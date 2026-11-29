import { Injectable } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type { AdminPixKeyReader } from '@/modules/gifts/application/ports/admin-pix-key.reader.port';
import type { RequestedBy } from '@/modules/gifts/application/ports/pix-key-store.port';
import type { PixKeyRecord } from '@/modules/gifts/domain/pix-key-view';
import { pixKeyRows } from '@/modules/gifts/infrastructure/persistence/pix-key-rows';

@Injectable()
export class PrismaAdminPixKeyReader implements AdminPixKeyReader {
  constructor(private readonly db: BackofficePrismaService) {}

  rows({ weddingId }: { weddingId: string }): Promise<(PixKeyRecord & RequestedBy)[]> {
    return pixKeyRows({ client: this.db, weddingId });
  }
}
