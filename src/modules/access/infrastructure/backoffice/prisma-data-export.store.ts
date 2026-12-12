import { Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type { DataExportStore } from '@/modules/access/application/ports/data-export-store.port';

/** A função `request_data_export` trava a conta e decide tudo numa transação só. */
@Injectable()
export class PrismaDataExportStore implements DataExportStore {
  constructor(private readonly transaction: BackofficeTransaction) {}

  async request({
    id,
    userId,
    tokenHash,
    expiresAt,
    now,
  }: Parameters<DataExportStore['request']>[0]): ReturnType<DataExportStore['request']> {
    const [row] = await this.transaction.client().$queryRaw<
      { result: string; available_at: Date | null; email: string | null }[]
    >`SELECT * FROM request_data_export(${id}::uuid, ${userId}::uuid, ${tokenHash},
        ${expiresAt}::timestamptz, ${now}::timestamptz)`;
    if (row.result === 'ok') return { result: 'ok', email: row.email as string };
    if (row.result === 'not_found') return { result: 'not_found' };
    return {
      result: row.result as 'recent_access_change' | 'too_many' | 'scheduled',
      availableAt: row.available_at as Date,
    };
  }

  async name({ userId }: { userId: string }): Promise<string | null> {
    const user = await this.transaction
      .client()
      .user.findUnique({ where: { id: userId }, select: { name: true } });
    return user?.name ?? null;
  }

  async log({ userId, now, ipHash }: { userId: string; now: Date; ipHash: string | null }) {
    await this.transaction.client().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action: 'user.data_export_requested',
        actorKind: 'user',
        actorUserId: userId,
        entityType: 'user',
        entityId: userId,
        data: {},
        ipHash,
      },
    });
  }
}
