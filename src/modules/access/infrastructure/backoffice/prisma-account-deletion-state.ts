import { Injectable } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type { AccountDeletionState } from '@/modules/access/application/ports/account-deletion-state.port';

/** Pela conexão do backoffice: o guard roda antes da transação da requisição (sem RLS). */
@Injectable()
export class PrismaAccountDeletionState implements AccountDeletionState {
  constructor(private readonly prisma: BackofficePrismaService) {}

  async openEndsOn({ userId }: { userId: string }): Promise<string | null> {
    const request = await this.prisma.accountDeletionRequest.findFirst({
      where: { userId, status: { in: ['scheduled', 'waiting_lock'] } },
      select: { accessEndsOn: true },
    });
    return request?.accessEndsOn.toISOString().slice(0, 10) ?? null;
  }
}
