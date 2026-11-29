import { Injectable } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type { PixKeyActivationStore } from '@/modules/gifts/application/ports/pix-key-activation.port';

/** Pela conexão do backoffice: a função trava o Wedding antes de trocar a chave. */
@Injectable()
export class PrismaPixKeyActivationStore implements PixKeyActivationStore {
  constructor(private readonly prisma: BackofficePrismaService) {}

  async dueWeddings({ now, weddingId }: { now: Date; weddingId?: string }): Promise<string[]> {
    const rows = await this.prisma.pixKey.findMany({
      where: { status: 'pending_activation', activeFrom: { lte: now }, weddingId },
      orderBy: { weddingId: 'asc' },
      select: { weddingId: true },
    });
    return rows.map((row) => row.weddingId);
  }

  async activate({
    weddingId,
    now,
    alertId,
  }: {
    weddingId: string;
    now: Date;
    alertId: string;
  }): Promise<boolean> {
    const [row] = await this.prisma.$queryRaw<{ activated: boolean }[]>`
      SELECT activate_due_pix_key(${weddingId}::uuid, ${now}::timestamptz,
                                  ${alertId}::uuid) AS activated`;
    return row.activated;
  }
}
