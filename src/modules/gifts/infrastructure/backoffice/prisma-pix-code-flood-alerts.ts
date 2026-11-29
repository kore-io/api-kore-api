import { Injectable } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type { PixCodeFloodAlerts } from '@/modules/gifts/application/ports/pix-code-volume.port';

/** O alerta do Admin, um em aberto por casamento (índice único dos alertas). */
@Injectable()
export class PrismaPixCodeFloodAlerts implements PixCodeFloodAlerts {
  constructor(private readonly prisma: BackofficePrismaService) {}

  async open({
    weddingId,
    day,
    codes,
    now,
  }: {
    weddingId: string;
    day: string;
    codes: number;
    now: Date;
  }): Promise<void> {
    // O casamento pode ter sido expurgado entre o pedido e a rodada.
    if ((await this.prisma.wedding.count({ where: { id: weddingId } })) === 0) return;
    await this.prisma.alert.createMany({
      data: [
        {
          id: uuidV7({ now: now.getTime() }),
          createdAt: now,
          type: 'pix_code_flood',
          status: 'open',
          weddingId,
          entityType: 'wedding',
          entityId: weddingId,
          data: { codes, day },
        },
      ],
      skipDuplicates: true,
    });
  }
}
