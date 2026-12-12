import type { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';

interface AlertRow {
  type: string;
  weddingId: string | null;
  entityType: string;
  entityId: string;
  data: unknown;
}

/** Conta RN15 e RN16: os alertas do encerramento e do recadastro, da entidade `referrer`. */
const CLOSING_ALERT_TYPES = [
  'referrer_possible_return',
  'closing_adjustment_written_off',
  'closing_payout_check',
  'closing_payout_stalled',
];

const record = (data: unknown): Record<string, unknown> =>
  data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const uuid = (value: unknown): string | null =>
  typeof value === 'string' && UUID.test(value) ? value : null;
const ids = (values: (string | null)[]) => [...new Set(values.filter((id) => id !== null))];
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
const otherWeddingIdOf = (row: AlertRow): string | null =>
  row.type === 'pix_key_shared' && record(row.data).source === 'wedding'
    ? uuid(record(row.data).otherWeddingId)
    : null;

/**
 * A pessoa do alerta. O do prazo do titular é do pedido, e guarda a pessoa no
 * `data` (a função que o abre não preenche `user_id`).
 */
export const alertUserId = (row: {
  type: string;
  userId: string | null;
  data: unknown;
}): string | null =>
  row.userId ?? (row.type === 'data_subject_deadline' ? uuid(record(row.data).userId) : null);

/**
 * O que a tela dos alertas mostra e o alerta não grava (decisão 415(8)): os
 * nomes, o valor do repasse, o código do pagamento e o bloqueio do casamento,
 * lidos pelos ids na hora, em poucas leituras pela página inteira. Nada disso
 * é copiado para o `data`: sem dado pessoal repetido nem nome velho. Os nomes
 * dos casais (o da linha e o outro casamento do `pix_key_shared`, decisão
 * 437(4)) saem de uma leitura só.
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
  const [payouts, payments, blocked, partners] = await Promise.all([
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
    db.partner.findMany({
      where: { weddingId: { in: ids([...weddingIds, ...rows.map(otherWeddingIdOf)]) } },
      orderBy: { slot: 'asc' },
      select: { weddingId: true, displayName: true },
    }),
  ]);
  const couple = new Map<string, string[]>();
  for (const partner of partners)
    couple.set(partner.weddingId, [
      ...(couple.get(partner.weddingId) ?? []),
      firstName(partner.displayName),
    ]);
  // Sem pessoas (casamento expurgado ou que não existe), nulo.
  const coupleNames = (weddingId: string | null): string | null =>
    weddingId ? (couple.get(weddingId)?.join(' & ') ?? null) : null;
  const payoutOf = new Map(payouts.map((payout) => [payout.id, payout]));
  const shortCodeOf = new Map(payments.map((payment) => [payment.id, payment.shortCode]));
  const blockedIds = new Set(blocked.map((wedding) => wedding.id));

  const referrerIdOf = (row: AlertRow): string | null => {
    if (row.type === 'payout_failed') return payoutOf.get(row.entityId)?.referrerId ?? null;
    if (row.type === 'manual_adjustment') return uuid(record(row.data).referrerId);
    // Decisão 441(1): o alerta de trocas de chave é do indicador (entityType `referrer`).
    if (row.type === 'pix_key_churn' && row.entityType === 'referrer') return uuid(row.entityId);
    if (CLOSING_ALERT_TYPES.includes(row.type) && row.entityType === 'referrer')
      return uuid(row.entityId);
    return null;
  };
  const staffIdOf = (row: AlertRow): string | null => {
    if (row.type === 'manual_adjustment') return uuid(record(row.data).adminUserId);
    if (
      row.type === 'access_email_changed' ||
      row.type === 'access_email_unlocked' ||
      row.type === 'data_subject_request_by_admin'
    )
      return uuid(record(row.data).byUserId);
    return null;
  };
  const [referrers, staff, organizations] = await Promise.all([
    db.referrer.findMany({
      where: { id: { in: ids(rows.map(referrerIdOf)) } },
      select: {
        id: true,
        user: { select: { name: true, status: true } },
        planner: { select: { creditName: true } },
      },
    }),
    db.user.findMany({
      where: { id: { in: ids(rows.map(staffIdOf)) } },
      select: { id: true, name: true },
    }),
    db.organization.findMany({
      where: { id: { in: entityIds('organization_without_owner', 'organization') } },
      select: { id: true, name: true },
    }),
  ]);
  const organizationName = new Map(
    organizations.map((organization) => [organization.id, organization.name]),
  );
  const referrerName = new Map(
    referrers.map((referrer) => [referrer.id, referrer.planner?.creditName ?? referrer.user.name]),
  );
  const deletedReferrers = new Set(
    referrers.filter(({ user }) => user.status === 'deleted').map(({ id }) => id),
  );
  const staffName = new Map(staff.map((user) => [user.id, user.name]));
  const nameOfReferrer = (row: AlertRow) => referrerName.get(referrerIdOf(row) ?? '') ?? null;
  const nameOfStaff = (row: AlertRow) => staffName.get(staffIdOf(row) ?? '') ?? null;

  return {
    coupleNames,
    blocked: (weddingId: string | null) => weddingId !== null && blockedIds.has(weddingId),
    dataOf: (row: AlertRow): unknown => {
      switch (row.type) {
        case 'payout_failed':
          return {
            ...record(row.data),
            amountCents: payoutOf.get(row.entityId)?.amountCents ?? null,
            referrerName: nameOfReferrer(row),
            referrerNameAccountDeleted: deletedReferrers.has(referrerIdOf(row) ?? ''),
          };
        case 'manual_adjustment':
          return {
            ...record(row.data),
            referrerName: nameOfReferrer(row),
            referrerNameAccountDeleted: deletedReferrers.has(referrerIdOf(row) ?? ''),
            adminName: nameOfStaff(row),
          };
        case 'pix_key_churn':
          return {
            ...record(row.data),
            referrerId: referrerIdOf(row),
            referrerName: nameOfReferrer(row),
            referrerNameAccountDeleted: deletedReferrers.has(referrerIdOf(row) ?? ''),
          };
        case 'access_email_changed':
        case 'access_email_unlocked':
        case 'data_subject_request_by_admin':
          return { ...record(row.data), byName: nameOfStaff(row) };
        case 'organization_without_owner':
          return {
            ...record(row.data),
            organizationName: organizationName.get(row.entityId) ?? null,
          };
        case 'referrer_possible_return':
        case 'closing_adjustment_written_off':
        case 'closing_payout_check':
        case 'closing_payout_stalled':
          // O indicador (o novo, no possível retorno); sem o documento, que nunca entra no alerta.
          return {
            ...record(row.data),
            referrerId: referrerIdOf(row),
            referrerName: nameOfReferrer(row),
            referrerNameAccountDeleted: deletedReferrers.has(referrerIdOf(row) ?? ''),
          };
        case 'pix_key_shared':
          // A chave de indicador (`source = referrer`) não tem outro casal.
          return record(row.data).source === 'wedding'
            ? { ...record(row.data), otherCoupleNames: coupleNames(otherWeddingIdOf(row)) }
            : row.data;
        case 'webhook_failure':
          return { ...record(row.data), shortCode: shortCodeOf.get(row.entityId) ?? null };
        default:
          return row.data;
      }
    },
  };
}
