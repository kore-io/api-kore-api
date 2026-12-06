import type { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';

interface AlertRow {
  type: string;
  weddingId: string | null;
  entityType: string;
  entityId: string;
  data: unknown;
}

const record = (data: unknown): Record<string, unknown> =>
  data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const uuid = (value: unknown): string | null =>
  typeof value === 'string' && UUID.test(value) ? value : null;
const ids = (values: (string | null)[]) => [...new Set(values.filter((id) => id !== null))];

/**
 * O que a tela dos alertas mostra e o alerta não grava (decisão 415(8)): os
 * nomes, o valor do repasse, o código do pagamento e o bloqueio do casamento,
 * lidos pelos ids na hora, em poucas leituras pela página inteira. Nada disso
 * é copiado para o `data`: sem dado pessoal repetido nem nome velho.
 */
export async function loadAlertDetails({
  db,
  rows,
  weddingIds,
}: {
  db: BackofficePrismaService;
  rows: AlertRow[];
  weddingIds: string[];
}) {
  const entityIds = (type: string, entityType: string) =>
    ids(
      rows
        .filter((row) => row.type === type && row.entityType === entityType)
        .map((row) => uuid(row.entityId)),
    );
  const [payouts, payments, blocked] = await Promise.all([
    db.payout.findMany({
      where: { id: { in: entityIds('payout_failed', 'payout') } },
      select: { id: true, amountCents: true, referrerId: true },
    }),
    db.payment.findMany({
      where: { id: { in: entityIds('webhook_failure', 'payment') } },
      select: { id: true, shortCode: true },
    }),
    db.wedding.findMany({
      where: { id: { in: weddingIds }, blockedAt: { not: null } },
      select: { id: true },
    }),
  ]);
  const payoutOf = new Map(payouts.map((payout) => [payout.id, payout]));
  const shortCodeOf = new Map(payments.map((payment) => [payment.id, payment.shortCode]));
  const blockedIds = new Set(blocked.map((wedding) => wedding.id));

  const referrerIdOf = (row: AlertRow): string | null => {
    if (row.type === 'payout_failed') return payoutOf.get(row.entityId)?.referrerId ?? null;
    if (row.type === 'manual_adjustment') return uuid(record(row.data).referrerId);
    // Decisão 441(1): o alerta de trocas de chave é do indicador (entityType `referrer`).
    if (row.type === 'pix_key_churn' && row.entityType === 'referrer') return uuid(row.entityId);
    return null;
  };
  const staffIdOf = (row: AlertRow): string | null => {
    if (row.type === 'manual_adjustment') return uuid(record(row.data).adminUserId);
    if (row.type === 'access_email_changed' || row.type === 'access_email_unlocked')
      return uuid(record(row.data).byUserId);
    return null;
  };
  const [referrers, staff] = await Promise.all([
    db.referrer.findMany({
      where: { id: { in: ids(rows.map(referrerIdOf)) } },
      select: {
        id: true,
        user: { select: { name: true } },
        planner: { select: { creditName: true } },
      },
    }),
    db.user.findMany({
      where: { id: { in: ids(rows.map(staffIdOf)) } },
      select: { id: true, name: true },
    }),
  ]);
  const referrerName = new Map(
    referrers.map((referrer) => [referrer.id, referrer.planner?.creditName ?? referrer.user.name]),
  );
  const staffName = new Map(staff.map((user) => [user.id, user.name]));
  const nameOfReferrer = (row: AlertRow) => referrerName.get(referrerIdOf(row) ?? '') ?? null;
  const nameOfStaff = (row: AlertRow) => staffName.get(staffIdOf(row) ?? '') ?? null;

  return {
    blocked: (weddingId: string | null) => weddingId !== null && blockedIds.has(weddingId),
    dataOf: (row: AlertRow): unknown => {
      switch (row.type) {
        case 'payout_failed':
          return {
            ...record(row.data),
            amountCents: payoutOf.get(row.entityId)?.amountCents ?? null,
            referrerName: nameOfReferrer(row),
          };
        case 'manual_adjustment':
          return {
            ...record(row.data),
            referrerName: nameOfReferrer(row),
            adminName: nameOfStaff(row),
          };
        case 'pix_key_churn':
          return {
            ...record(row.data),
            referrerId: referrerIdOf(row),
            referrerName: nameOfReferrer(row),
          };
        case 'access_email_changed':
        case 'access_email_unlocked':
          return { ...record(row.data), byName: nameOfStaff(row) };
        case 'webhook_failure':
          return { ...record(row.data), shortCode: shortCodeOf.get(row.entityId) ?? null };
        default:
          return row.data;
      }
    },
  };
}
