import { groupCommissionParts } from '@/modules/billing/domain/payouts/commission-parts';
import { deletionStatesOf } from './deletion-states';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type { AdminReferrerClosing } from '@/modules/backoffice/application/ports/admin-referrers.reader.port';
import type { StaffRole } from '@/modules/backoffice/domain/staff';
import type {
  AdminReferrerBalances,
  AdminReferrerListQuery,
  AdminReferrerPayout,
  AdminReferrerPixKey,
  AdminReferrerProfile,
  AdminReferrerRow,
  AdminReferrersReader,
  AdminReferrerStatementEntry,
  AdminReferrerStatus,
  AdminReferrerTab,
  AdminReferrerTabContent,
} from '@/modules/backoffice/application/ports/admin-referrers.reader.port';
import type {
  AdminWeddingRow,
  Page,
} from '@/modules/backoffice/application/ports/admin-weddings.reader.port';
import {
  failedChecksLockedUntil,
  supportChangeAdminOnlyUntil,
} from '@/modules/backoffice/domain/access-email-change';
import { recentFailedChecks } from './prisma-access-email-changes';
import { paymentCode } from './prisma-admin-payments.reader';
import { escapeLike } from './prisma-admin-insights.reader';
import { ADMIN_PAGE_SIZE, ROW_SELECT, toRow } from './prisma-admin-weddings.reader';

const STATEMENT_PAGE_SIZE = 50;

/** O repasse ainda não pago: o dinheiro "em repasse". */
const OPEN_PAYOUT = Prisma.sql`('requested', 'held', 'processing')`;

interface RowSource {
  id: string;
  kind: 'planner';
  name: string | null;
  credit_name: string | null;
  email: string | null;
  account_deleted: boolean;
  cities: string[] | null;
  status: AdminReferrerStatus;
  couples_count: bigint;
  available_cents: bigint;
  pending_cents: bigint;
  received_cents: bigint;
  in_payout_cents: bigint;
  payout_requested: boolean;
}

/**
 * As colunas da linha (RN08). As somas saem do Postgres como `bigint` (G8) e
 * seguem a regra dos saldos da indicadora (Comissões do indicador RN02 e
 * RN07): `blocked`, `held` e `reversed` ficam fora; o Disponível soma os
 * ajustes sem repasse; o "em repasse" e o Já recebido contam as comissões e os
 * ajustes pelo estado do repasse em que estão.
 */
const ROW_COLUMNS = Prisma.sql`
  r.id, r.kind, u.name, pl.credit_name, u.email::text AS email, (u.status = 'deleted') AS account_deleted, pl.cities, r.status,
  (SELECT count(*) FROM weddings w WHERE w.referrer_id = r.id AND w.status <> 'purged') AS couples_count,
  (SELECT coalesce(sum(c.amount_cents), 0) FROM commissions c
     WHERE c.referrer_id = r.id AND c.status = 'available' AND c.payout_id IS NULL)
  + (SELECT coalesce(sum(a.amount_cents), 0) FROM commission_adjustments a
     WHERE a.referrer_id = r.id AND a.payout_id IS NULL) AS available_cents,
  (SELECT coalesce(sum(c.amount_cents), 0) FROM commissions c
     WHERE c.referrer_id = r.id AND c.status = 'pending') AS pending_cents,
  (SELECT coalesce(sum(c.amount_cents), 0) FROM commissions c
     WHERE c.referrer_id = r.id AND c.status = 'paid')
  + (SELECT coalesce(sum(a.amount_cents), 0) FROM commission_adjustments a
     JOIN payouts p ON p.id = a.payout_id
     WHERE a.referrer_id = r.id AND p.status = 'paid') AS received_cents,
  (SELECT coalesce(sum(c.amount_cents), 0) FROM commissions c
     JOIN payouts p ON p.id = c.payout_id
     WHERE c.referrer_id = r.id AND c.status = 'available' AND p.status IN ${OPEN_PAYOUT})
  + (SELECT coalesce(sum(a.amount_cents), 0) FROM commission_adjustments a
     JOIN payouts p ON p.id = a.payout_id
     WHERE a.referrer_id = r.id AND p.status IN ${OPEN_PAYOUT}) AS in_payout_cents,
  EXISTS (SELECT 1 FROM payouts p
     WHERE p.referrer_id = r.id AND p.status = 'requested') AS payout_requested`;

const FROM = Prisma.sql`
  FROM referrers r
  JOIN users u ON u.id = r.user_id
  LEFT JOIN planners pl ON pl.referrer_id = r.id`;

function toRowOf({ row, role }: { row: RowSource; role: StaffRole }): AdminReferrerRow {
  const balances: AdminReferrerBalances = {
    availableCents: Number(row.available_cents),
    pendingCents: Number(row.pending_cents),
    receivedCents: Number(row.received_cents),
    // O valor em repasse é do Admin, como a tag (decisões 69 e 423(1)).
    ...(role === 'admin' ? { inPayoutCents: Number(row.in_payout_cents) } : {}),
  };
  return {
    id: row.id,
    kind: row.kind,
    name: row.name ?? '',
    creditName: row.credit_name,
    email: row.email,
    accountDeleted: row.account_deleted,
    cities: row.cities ?? [],
    status: row.status,
    couplesCount: Number(row.couples_count),
    balances,
    // "Repasses pedidos" é do Admin (decisão 69).
    ...(role === 'admin' ? { payoutRequested: row.payout_requested } : {}),
  };
}

const partnerNames = (first: string | null, second: string | null) =>
  [first, second]
    .map((name) => (name ?? '').trim().split(/\s+/)[0] ?? '')
    .filter((name) => name.length > 0)
    .join(' & ');

const STALLED_AFTER_MS = 30 * 86_400_000;

/**
 * O encerramento de quem saiu, pelo estado do banco (a mesma função que a rotina usa). O que
 * a rotina ainda vai fazer (`ready`, `negative`) aparece como a espera de antes.
 */
async function closingOf({
  db,
  referrerId,
  now,
}: {
  db: Prisma.TransactionClient;
  referrerId: string;
  now: Date;
}): Promise<AdminReferrerClosing | null> {
  const [row] = await db.$queryRaw<
    {
      state: string;
      reason: AdminReferrerClosing['reason'];
      balance_cents: number;
      since: Date | null;
      deactivated_at: Date | null;
      first_paid: boolean;
      expected: Date | null;
    }[]
  >`SELECT s.state, s.reason, s.balance_cents, s.since, r.deactivated_at,
           EXISTS (SELECT 1 FROM payouts p
                   WHERE p.referrer_id = r.id AND p.is_closing AND p.status = 'paid') AS first_paid,
           (SELECT CASE WHEN bool_or((c.available_at AT TIME ZONE 'America/Sao_Paulo')::date
                                < (${now}::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date)
                        THEN NULL ELSE max(c.available_at) END
            FROM commissions c
            WHERE c.referrer_id = r.id AND commission_awaits_installment(c)) AS expected
    FROM referrer_closing_state(${referrerId}::uuid, ${now}::timestamptz) s
    JOIN referrers r ON r.id = ${referrerId}::uuid`;
  if (!row || row.state === 'not_closing' || row.state === 'empty') return null;
  const state: AdminReferrerClosing['state'] =
    row.state === 'ready' || row.state === 'negative'
      ? 'waiting_commissions'
      : (row.state as AdminReferrerClosing['state']);
  const since = row.since ?? row.deactivated_at ?? now;
  const waitsOnAdmin = state === 'checking' || state === 'no_pix_key' || state === 'created';
  return {
    state,
    reason: state === 'checking' ? row.reason : null,
    balanceCents: row.balance_cents,
    firstPayoutPaid: row.first_paid,
    expectedDate: state === 'waiting_installments' ? row.expected : null,
    since,
    stalledSince:
      waitsOnAdmin && now.getTime() - since.getTime() >= STALLED_AFTER_MS ? since : null,
  };
}

interface TabRead {
  tx: Prisma.TransactionClient;
  referrerId: string;
  page: number;
}

/** Pela conexão do backoffice (decisão 180(5)): fora da RLS por casamento. */
@Injectable()
export class PrismaAdminReferrersReader implements AdminReferrersReader {
  constructor(private readonly db: BackofficePrismaService) {}

  async list(query: AdminReferrerListQuery & { role: StaffRole }): Promise<Page<AdminReferrerRow>> {
    const and: Prisma.Sql[] = [Prisma.sql`r.kind = ${query.kind}::referrer_kind`];
    if (query.status) and.push(Prisma.sql`r.status = ${query.status}::referrer_status`);
    // A cidade como foi escrita no perfil, sem diferenciar maiúsculas.
    if (query.city)
      and.push(
        Prisma.sql`EXISTS (SELECT 1 FROM unnest(pl.cities) city WHERE lower(city) = lower(${query.city}))`,
      );
    if (query.hasPayout !== undefined)
      and.push(
        Prisma.sql`${query.hasPayout ? Prisma.empty : Prisma.sql`NOT`} EXISTS (SELECT 1 FROM payouts p
          WHERE p.referrer_id = r.id AND p.status = 'requested')`,
      );
    // O nome ou o e-mail, sem acento e sem diferenciar maiúsculas (decisão 388).
    if (query.q) {
      const pattern = Prisma.sql`lower(f_unaccent(${`%${escapeLike(query.q)}%`}))`;
      and.push(Prisma.sql`(lower(f_unaccent(coalesce(u.name, ''))) LIKE ${pattern} ESCAPE '\\'
        OR lower(f_unaccent(u.email::text)) LIKE ${pattern} ESCAPE '\\')`);
    }
    const where = Prisma.sql`WHERE ${Prisma.join(and, ' AND ')}`;
    const [counted, rows] = await Promise.all([
      this.db.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS total ${FROM} ${where}`,
      this.db.$queryRaw<RowSource[]>`
        SELECT ${ROW_COLUMNS} ${FROM} ${where}
        ORDER BY u.name COLLATE "pt-BR-x-icu" NULLS LAST, r.id
        LIMIT ${ADMIN_PAGE_SIZE} OFFSET ${(query.page - 1) * ADMIN_PAGE_SIZE}`,
    ]);
    return {
      items: rows.map((row) => toRowOf({ row, role: query.role })),
      page: query.page,
      pageSize: ADMIN_PAGE_SIZE,
      total: Number(counted[0]?.total ?? 0),
    };
  }

  detail({
    tab,
    page,
    ...query
  }: {
    referrerId: string;
    role: StaffRole;
    tab: AdminReferrerTab;
    page: number;
    now: Date;
  }) {
    return this.db.readSnapshot(async (tx) => {
      const profile = await this.profile({ tx, ...query });
      if (!profile) return null;
      return { profile, content: await this.tabContent({ tx, ...query, tab, page }) };
    });
  }

  private async tabContent({
    tab,
    ...query
  }: TabRead & { tab: AdminReferrerTab }): Promise<AdminReferrerTabContent> {
    switch (tab) {
      case 'weddings':
        return { tab, weddings: await this.weddings(query) };
      case 'commissions':
        return { tab, statement: await this.statement(query) };
      case 'payouts':
        return {
          tab,
          payouts: await this.payouts(query),
          pixKeyHistory: await this.pixKeyHistory(query),
        };
    }
  }

  private async profile({
    tx,
    referrerId,
    role,
    now,
  }: {
    tx: Prisma.TransactionClient;
    referrerId: string;
    role: StaffRole;
    now: Date;
  }): Promise<AdminReferrerProfile | null> {
    const [row] = await tx.$queryRaw<
      (RowSource & {
        created_at: Date;
        rate_percent: number;
        tax_id_type: 'cpf' | 'cnpj' | null;
        tax_id_encrypted: string | null;
        user_id: string;
        has_tax_id_hash: boolean;
        access_email_changed_at: Date | null;
      })[]
    >`
      SELECT ${ROW_COLUMNS}, r.created_at, r.rate_percent, r.tax_id_type, r.tax_id_encrypted,
             r.user_id::text AS user_id, r.tax_id_hash IS NOT NULL AS has_tax_id_hash,
             u.access_email_changed_at
      ${FROM}
      WHERE r.id = ${referrerId}::uuid AND r.kind = 'planner'`;
    if (!row) return null;
    let block: AdminReferrerProfile['block'] = null;
    if (row.status === 'blocked') {
      const log = await tx.applicationLog.findFirst({
        where: { action: 'referrer.blocked', entityType: 'referrer', entityId: referrerId },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, actorUserId: true, data: true },
      });
      if (log) {
        const by = log.actorUserId
          ? await tx.user.findUnique({
              where: { id: log.actorUserId },
              select: { id: true, name: true },
            })
          : null;
        const reason = (log.data as { reason?: unknown } | null)?.reason;
        block = {
          blockedAt: log.createdAt,
          blockedBy: by ? { userId: by.id, name: by.name } : null,
          reason: typeof reason === 'string' ? reason : null,
        };
      }
    }
    // A chave Pix mascarada é do Admin (decisão 69).
    const pixKey =
      role === 'admin'
        ? await tx.referrerPixKey.findFirst({
            where: { referrerId, status: 'active' },
            orderBy: { activeFrom: 'desc' },
            select: { keyMasked: true },
          })
        : undefined;
    const closing =
      role === 'admin' && row.status === 'inactive'
        ? await closingOf({ db: tx, referrerId, now })
        : null;
    const [openCancel, failures] = await Promise.all([
      tx.emailChange.findFirst({
        where: { userId: row.user_id, canceledAt: null, cancelExpiresAt: { gt: now } },
        orderBy: { cancelExpiresAt: 'desc' },
        select: { cancelExpiresAt: true },
      }),
      recentFailedChecks({ db: tx, referrerId, now }),
    ]);
    return {
      ...toRowOf({ row, role }),
      userId: row.user_id,
      deletionState:
        (await deletionStatesOf({ db: tx, userIds: [row.user_id] })).get(row.user_id) ?? null,
      accessEmailChange: {
        taxIdCheck: row.has_tax_id_hash,
        lockedUntil: failedChecksLockedUntil({ failures }),
        adminOnlyUntil: supportChangeAdminOnlyUntil({
          changedAt: row.access_email_changed_at,
          cancelExpiresAt: openCancel?.cancelExpiresAt ?? null,
          now,
        }),
      },
      createdAt: row.created_at,
      ratePercent: row.rate_percent,
      taxIdType: row.tax_id_type,
      taxIdEncrypted: row.tax_id_encrypted,
      ...(role === 'admin' ? { pixKeyMasked: pixKey?.keyMasked ?? null, closing } : {}),
      block,
    };
  }

  private async weddings({ tx, referrerId, page }: TabRead): Promise<Page<AdminWeddingRow>> {
    const where = { referrerId, status: { not: 'purged' as const } };
    const [total, weddings] = await Promise.all([
      tx.wedding.count({ where }),
      tx.wedding.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * ADMIN_PAGE_SIZE,
        take: ADMIN_PAGE_SIZE,
        select: ROW_SELECT,
      }),
    ]);
    return { items: weddings.map(toRow), page, pageSize: ADMIN_PAGE_SIZE, total };
  }

  /** O extrato (aba Comissões): as comissões e os ajustes, do mais novo ao mais velho. */
  private async statement({
    tx,
    referrerId,
    page,
  }: TabRead): Promise<Page<AdminReferrerStatementEntry>> {
    // Uma linha por pagamento, e não por parte; os ajustes do estorno das partes já pagas também
    // se juntam, um por repasse em que entraram (decisão 524).
    const entries = Prisma.sql`
      SELECT 'commission' AS kind, (array_agg(c.id ORDER BY c.installment_number))[1] AS id,
             min(c.created_at) AS created_at, array_agg(c.id) AS ids, c.payment_id,
             (array_agg(c.id ORDER BY c.installment_number))[1] AS commission_id
      FROM commissions c WHERE c.referrer_id = ${referrerId}::uuid GROUP BY c.payment_id
      UNION ALL
      SELECT 'adjustment', (array_agg(a.id ORDER BY a.created_at, a.id))[1],
             min(a.created_at), array_agg(a.id), NULL,
             (array_agg(f.id))[1]
      FROM commission_adjustments a
      LEFT JOIN commissions c ON c.id = a.commission_id
      LEFT JOIN commissions f ON f.payment_id = c.payment_id AND f.installment_number = 1
      WHERE a.referrer_id = ${referrerId}::uuid
      GROUP BY COALESCE(c.payment_id, a.id), a.reason, a.payout_id`;
    const [counted, rows] = await Promise.all([
      tx.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS total FROM (${entries}) e`,
      tx.$queryRaw<
        {
          kind: 'commission' | 'adjustment';
          id: string;
          ids: string[];
          commission_id: string | null;
        }[]
      >`
        SELECT kind, id, ids, commission_id FROM (${entries}) e
        ORDER BY created_at DESC, id DESC
        LIMIT ${STATEMENT_PAGE_SIZE} OFFSET ${(page - 1) * STATEMENT_PAGE_SIZE}`,
    ]);
    const ids = (kind: 'commission' | 'adjustment') =>
      rows.filter((row) => row.kind === kind).flatMap((row) => row.ids);
    const [commissions, adjustments] = await Promise.all([
      tx.commission.findMany({
        where: { id: { in: ids('commission') } },
        select: {
          id: true,
          createdAt: true,
          weddingId: true,
          paymentId: true,
          installmentNumber: true,
          receivedAt: true,
          baseAmountCents: true,
          ratePercent: true,
          amountCents: true,
          status: true,
          blockReason: true,
          availableAt: true,
          paidAt: true,
          payoutId: true,
          payment: { select: { id: true, shortCode: true, kind: true, monthsCovered: true } },
          wedding: {
            select: {
              status: true,
              blockedAt: true,
              partners: { select: { slot: true, displayName: true }, orderBy: { slot: 'asc' } },
            },
          },
        },
      }),
      tx.commissionAdjustment.findMany({
        where: { id: { in: ids('adjustment') } },
        select: {
          id: true,
          createdAt: true,
          reason: true,
          amountCents: true,
          note: true,
          payoutId: true,
          createdBy: { select: { id: true, name: true } },
        },
      }),
    ]);
    const byId = new Map<string, AdminReferrerStatementEntry>();
    for (const commission of groupCommissionParts({ rows: commissions, now: new Date() })) {
      const purged = commission.wedding.status === 'purged';
      const [first, second] = commission.wedding.partners;
      byId.set(commission.id, {
        kind: 'commission',
        id: commission.id,
        createdAt: commission.createdAt,
        weddingId: purged ? null : commission.weddingId,
        coupleNames: purged
          ? null
          : partnerNames(first?.displayName ?? null, second?.displayName ?? null) || null,
        paymentKind: commission.payment.kind,
        monthsCovered: commission.payment.monthsCovered,
        paymentId: commission.payment.id,
        paymentCode: paymentCode(commission.payment.shortCode),
        weddingBlocked: !purged && commission.wedding.blockedAt !== null,
        baseAmountCents: commission.baseAmountCents,
        ratePercent: commission.ratePercent,
        amountCents: commission.amountCents,
        status: commission.status,
        blockReason: commission.blockReason,
        parts: commission.parts,
        availableAt: commission.availableAt,
        paidAt: commission.paidAt,
        payoutId: commission.payoutId,
      });
    }
    for (const row of rows.filter(({ kind }) => kind === 'adjustment')) {
      const own = adjustments.filter(({ id }) => row.ids.includes(id));
      const adjustment = own.find(({ id }) => id === row.id);
      if (!adjustment) continue;
      byId.set(row.id, {
        kind: 'adjustment',
        id: row.id,
        createdAt: adjustment.createdAt,
        reason: adjustment.reason,
        amountCents: own.reduce((total, { amountCents }) => total + amountCents, 0),
        note: adjustment.note,
        // O da linha do pagamento no extrato: a primeira parte.
        commissionId: row.commission_id,
        payoutId: adjustment.payoutId,
        createdBy: adjustment.createdBy
          ? { userId: adjustment.createdBy.id, name: adjustment.createdBy.name }
          : null,
      });
    }
    return {
      items: rows.flatMap((row) => byId.get(row.id) ?? []),
      page,
      pageSize: STATEMENT_PAGE_SIZE,
      total: Number(counted[0]?.total ?? 0),
    };
  }

  private async payouts({ tx, referrerId, page }: TabRead): Promise<Page<AdminReferrerPayout>> {
    const where = { referrerId };
    const [total, payouts] = await Promise.all([
      tx.payout.count({ where }),
      tx.payout.findMany({
        where,
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * ADMIN_PAGE_SIZE,
        take: ADMIN_PAGE_SIZE,
        select: {
          id: true,
          status: true,
          holdReason: true,
          isClosing: true,
          amountCents: true,
          pixKeyMasked: true,
          requestedAt: true,
          processingAt: true,
          paidAt: true,
          rejectedAt: true,
          rejectReason: true,
        },
      }),
    ]);
    return {
      // Nada grava o receiptKey ainda (decisão 424(1)).
      items: payouts.map(({ isClosing, ...payout }) => ({
        ...payout,
        closing: isClosing,
        receiptUrl: null,
      })),
      page,
      pageSize: ADMIN_PAGE_SIZE,
      total,
    };
  }

  /**
   * Só as chaves que já valeram: a ativa e as substituídas (a troca só
   * substitui a que estava ativa); as não confirmadas, as que esperam e as
   * canceladas ficam de fora (decisão 424(5)).
   */
  private async pixKeyHistory({
    tx,
    referrerId,
  }: Pick<TabRead, 'tx' | 'referrerId'>): Promise<AdminReferrerPixKey[]> {
    const keys = await tx.referrerPixKey.findMany({
      where: { referrerId, status: { in: ['active', 'replaced'] } },
      orderBy: [{ activeFrom: 'desc' }, { id: 'desc' }],
      select: { keyMasked: true, keyType: true, activeFrom: true, replacedAt: true },
    });
    return keys.map(({ keyMasked, keyType, activeFrom, replacedAt }) => ({
      pixKeyMasked: keyMasked,
      pixKeyType: keyType,
      activeFrom,
      replacedAt,
    }));
  }
}
