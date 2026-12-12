import type { Prisma } from '@/generated/prisma/client';
import type { AccountDeletionRequestHold } from '@/modules/billing/application/ports/account-deletion-execution.store.port';
import type { AccountDeletionHoldKind } from '@/modules/billing/application/ports/account-deletion-preview.reader.port';

/** As travas de um pedido de exclusão (Retenção RN06; o mesmo recorte da prévia). */
export async function readRequestHolds({
  db,
  requestId,
  now,
}: {
  db: Prisma.TransactionClient;
  requestId: string;
  now: Date;
}): Promise<AccountDeletionRequestHold[]> {
  const rows = await db.$queryRaw<
    { kind: AccountDeletionHoldKind; wedding_id: string | null; until: Date | null }[]
  >`SELECT kind, wedding_id::text AS wedding_id, until
    FROM account_deletion_request_holds(${requestId}::uuid, ${now}::timestamptz)`;
  return rows.map((row) => ({ kind: row.kind, weddingId: row.wedding_id, until: row.until }));
}
