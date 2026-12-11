import { Prisma } from '@/generated/prisma/client';
import type {
  DeletionHold,
  WeddingLifecycle,
} from '@/modules/access/application/ports/profile-directory.port';

/** Os campos do casamento de que sai o lifecycle (o /me e o Ver como o casal). */
export const WEDDING_LIFECYCLE_SELECT = {
  status: true,
  endDate: true,
  graceUntil: true,
  expiredAt: true,
  paidThrough: true,
  deletionScheduledFor: true,
  accountDeletionRequestId: true,
  blockedAt: true,
} as const;

const day = (value: Date | null): string | null => value?.toISOString().slice(0, 10) ?? null;

/** O lifecycle das faixas e do selo da Topbar (Data de saída do ar RN06; decisão 231). */
export function weddingLifecycle({
  wedding,
  deletionHold = null,
}: {
  deletionHold?: DeletionHold | null;
  wedding: {
    status: string;
    endDate: Date | null;
    graceUntil: Date | null;
    expiredAt: Date | null;
    paidThrough: Date | null;
    deletionScheduledFor: Date | null;
    accountDeletionRequestId: string | null;
    blockedAt: Date | null;
  };
}): WeddingLifecycle {
  return {
    status: wedding.status,
    blocked: wedding.blockedAt !== null,
    endDate: day(wedding.endDate),
    graceUntil: day(wedding.graceUntil),
    expiredAt: day(wedding.expiredAt),
    paidThrough: day(wedding.paidThrough),
    deletionScheduledFor: day(wedding.deletionScheduledFor),
    deletionSource: deletionSourceOf({ wedding }),
    deletionHold,
  };
}

/**
 * De onde veio a exclusão agendada (Conta RN09; contrato C10): a da conta de quem
 * era a única pessoa dona, a do casal, ou nenhuma.
 */
export function deletionSourceOf({
  wedding,
}: {
  wedding: { deletionScheduledFor: Date | null; accountDeletionRequestId: string | null };
}): 'account' | 'wedding' | null {
  if (wedding.deletionScheduledFor === null) return null;
  return wedding.accountDeletionRequestId ? 'account' : 'wedding';
}

type HoldRow = { wedding_id: string; kind: DeletionHold['kind']; until: Date | null };

/**
 * A trava que segura a lápide da exclusão da conta, por casamento (Conta RN11; Peneira A1).
 * Só a função devolve: a RLS do pedido não abre para o outro dono nem para a cerimonialista.
 * `fn` é a de quem lê pela RLS do casal (`wedding_account_deletion_hold`) ou a do backoffice.
 */
export async function deletionHoldsOf({
  client,
  weddingIds,
  now = new Date(),
  backoffice = false,
}: {
  client: {
    $queryRaw: <T>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Promise<T>;
  };
  weddingIds: string[];
  now?: Date;
  backoffice?: boolean;
}): Promise<Map<string, DeletionHold>> {
  if (weddingIds.length === 0) return new Map();
  const rows = backoffice
    ? await client.$queryRaw<HoldRow[]>(Prisma.sql`
        SELECT w.id::text AS wedding_id, h.kind, h.until
        FROM unnest(${weddingIds}::uuid[]) AS w(id)
        CROSS JOIN LATERAL account_deletion_hold_of_wedding(w.id, ${now}::timestamptz) h`)
    : await client.$queryRaw<HoldRow[]>(Prisma.sql`
        SELECT w.id::text AS wedding_id, h.kind, h.until
        FROM unnest(${weddingIds}::uuid[]) AS w(id)
        CROSS JOIN LATERAL wedding_account_deletion_hold(w.id, ${now}::timestamptz) h`);
  return new Map(
    rows.map((row) => [
      row.wedding_id,
      { kind: row.kind, until: row.until?.toISOString() ?? null },
    ]),
  );
}
