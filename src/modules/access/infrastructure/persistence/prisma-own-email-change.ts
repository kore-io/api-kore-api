import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type { OwnEmailChange } from '@/modules/access/application/ports/own-email-change.port';

/** Na transação da requisição, com a RLS ligada. */
@Injectable()
export class PrismaOwnEmailChange implements OwnEmailChange {
  constructor(private readonly tenant: TenantTransaction) {}

  latest({ userId }: { userId: string }) {
    return this.tenant.client().emailChange.findFirst({
      where: { userId },
      orderBy: { changedAt: 'desc' },
      select: { changedAt: true, cancelExpiresAt: true, canceledAt: true },
    });
  }
}
