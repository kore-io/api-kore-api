import { deletionStatesOf } from './deletion-states';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@/generated/prisma/client';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { DEFAULT_TIMEZONE } from '@/shared/kernel/time/local-date';
import { maskEmail } from '@/shared/kernel/text/mask-email';
import { loadLogActors } from './log-actors';
import { eventStaffSituation, eventWindow } from '@/modules/access/domain/event-staff/event-staff';
import { RECENT_ACCESS_CHANGE_MS } from '@/modules/access/domain/members/recent-access-change';
import type { StaffRole } from '@/modules/backoffice/domain/staff';
import {
  failedChecksLockedUntil,
  supportChangeAdminOnlyUntil,
} from '@/modules/backoffice/domain/access-email-change';
import { recentFailedChecks } from './prisma-access-email-changes';
import type {
  AdminReferrer,
  AdminWeddingFilter,
  AdminWeddingGeneral,
  AdminWeddingGuest,
  AdminWeddingListQuery,
  AdminWeddingLogEntry,
  AdminWeddingNumbers,
  AdminWeddingRow,
  AdminWeddingsReader,
  AdminWeddingTombstone,
  Page,
  WeddingOrigin,
} from '@/modules/backoffice/application/ports/admin-weddings.reader.port';
import { deletionHoldsOf } from '@/modules/access/infrastructure/persistence/wedding-lifecycle';
import { activeEmail } from '@/shared/kernel/account/active-email';

export const ADMIN_PAGE_SIZE = 25;
const LOG_PAGE_SIZE = 50;
const GUESTS_PAGE_SIZE = 100;
const IP_HASH_SHORT = 8;

const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] ?? '';

export const ROW_SELECT = {
  id: true,
  slug: true,
  eventDate: true,
  status: true,
  blockedAt: true,
  endDate: true,
  referralSource: true,
  partners: { select: { slot: true, displayName: true }, orderBy: { slot: 'asc' } },
  stats: { select: { guestsTotal: true, rsvpPercent: true } },
  referrer: {
    select: {
      id: true,
      kind: true,
      user: { select: { name: true, status: true } },
      planner: { select: { creditName: true } },
    },
  },
  payments: { where: { status: 'pending' }, select: { id: true }, take: 1 },
  _count: { select: { memberships: { where: { role: 'owner', removedAt: null } } } },
} satisfies Prisma.WeddingSelect;

export type RowSource = Prisma.WeddingGetPayload<{ select: typeof ROW_SELECT }>;

/** O "where" de cada status do filtro (RN05; decisão 251(3)). */
function statusWhere(filter: AdminWeddingFilter): Prisma.WeddingWhereInput {
  const pendingPix: Prisma.WeddingWhereInput = { payments: { some: { status: 'pending' } } };
  switch (filter) {
    case 'blocked':
      return { blockedAt: { not: null } };
    case 'awaiting_payment':
      return { blockedAt: null, status: 'draft', ...pendingPix };
    case 'draft':
      return { blockedAt: null, status: 'draft', NOT: pendingPix };
    default:
      return { blockedAt: null, status: filter };
  }
}

function referrerOf(source: RowSource['referrer']): AdminReferrer | null {
  if (!source) return null;
  return {
    id: source.id,
    kind: source.kind,
    name: source.planner?.creditName ?? source.user.name ?? '',
    accountDeleted: source.user.status === 'deleted',
  };
}

function rsvpPercentOf(stats: RowSource['stats']): number | null {
  if (!stats || stats.guestsTotal === 0) return null;
  return Number(stats.rsvpPercent);
}

export function toRow(wedding: RowSource): AdminWeddingRow {
  const referrer = referrerOf(wedding.referrer);
  const origin: WeddingOrigin = referrer?.kind ?? 'couple';
  const displayStatus: AdminWeddingFilter = wedding.blockedAt
    ? 'blocked'
    : wedding.status === 'draft' && wedding.payments.length > 0
      ? 'awaiting_payment'
      : (wedding.status as AdminWeddingFilter);
  return {
    id: wedding.id,
    coupleNames: wedding.partners.map((partner) => firstName(partner.displayName)).join(' & '),
    slug: wedding.slug,
    eventDate: day(wedding.eventDate),
    status: wedding.status,
    displayStatus,
    blocked: wedding.blockedAt !== null,
    // A mesma conta do Ver como o casal, que recusa o casamento sem dono.
    hasOwner: wedding._count.memberships > 0,
    origin,
    referralSource: wedding.referralSource,
    referrer,
    rsvpPercent: rsvpPercentOf(wedding.stats),
    endDate: day(wedding.endDate),
  };
}

interface WeddingRead {
  tx: Prisma.TransactionClient;
  weddingId: string;
}

/** Pela conexão do backoffice (decisão 180(5)): o Backoffice lê fora da RLS por casamento. */
@Injectable()
export class PrismaAdminWeddingsReader implements AdminWeddingsReader {
  constructor(private readonly db: BackofficePrismaService) {}

  async list(query: AdminWeddingListQuery): Promise<Page<AdminWeddingRow>> {
    const and: Prisma.WeddingWhereInput[] = [{ status: { not: 'purged' } }];
    if (query.status) and.push(statusWhere(query.status));
    if (query.eventFrom) and.push({ eventDate: { gte: new Date(`${query.eventFrom}T00:00:00Z`) } });
    if (query.eventTo) and.push({ eventDate: { lte: new Date(`${query.eventTo}T00:00:00Z`) } });
    if (query.referrerId) and.push({ referrerId: query.referrerId });
    // Sem convidados, a taxa é "—" e o casamento só aparece em Todos (decisão 251(1)).
    if (query.rsvp === 'below_50')
      and.push({ stats: { guestsTotal: { gt: 0 }, rsvpPercent: { lt: 50 } } });
    if (query.rsvp === 'from_50')
      and.push({ stats: { guestsTotal: { gt: 0 }, rsvpPercent: { gte: 50 } } });
    const where: Prisma.WeddingWhereInput = { AND: and };
    const [total, weddings] = await Promise.all([
      this.db.wedding.count({ where }),
      this.db.wedding.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * ADMIN_PAGE_SIZE,
        take: ADMIN_PAGE_SIZE,
        select: ROW_SELECT,
      }),
    ]);
    return { items: weddings.map(toRow), page: query.page, pageSize: ADMIN_PAGE_SIZE, total };
  }

  general({
    weddingId,
    role,
    now = new Date(),
  }: {
    weddingId: string;
    role: StaffRole;
    now?: Date;
  }): Promise<AdminWeddingGeneral | AdminWeddingTombstone | null> {
    return this.db.readSnapshot((tx) => this.generalIn({ tx, weddingId, role, now }));
  }

  private async generalIn({
    tx,
    weddingId,
    role,
    now,
  }: {
    tx: Prisma.TransactionClient;
    weddingId: string;
    role: StaffRole;
    now: Date;
  }): Promise<AdminWeddingGeneral | AdminWeddingTombstone | null> {
    const wedding = await tx.wedding.findUnique({
      where: { id: weddingId },
      select: {
        ...ROW_SELECT,
        createdAt: true,
        timezone: true,
        purgedAt: true,
        publishedAt: true,
        graceUntil: true,
        purgeAt: true,
        deletionScheduledFor: true,
        blockedByUserId: true,
        memberships: {
          where: { removedAt: null },
          orderBy: { createdAt: 'asc' },
          select: {
            role: true,
            createdAt: true,
            user: { select: { id: true, name: true, email: true, accessEmailChangedAt: true } },
          },
        },
      },
    });
    if (!wedding) return null;
    if (wedding.status === 'purged')
      return {
        id: wedding.id,
        status: 'purged',
        purgedAt: wedding.purgedAt,
        referrer: referrerOf(wedding.referrer),
        referralSource: wedding.referralSource,
        createdAt: wedding.createdAt,
      };
    // O Pix pendente tem valor: só o Admin (RN02; decisão 69).
    const pending =
      role === 'admin'
        ? await tx.payment.findFirst({
            where: { weddingId, status: 'pending' },
            orderBy: { createdAt: 'desc' },
            select: { id: true, method: true, amountCents: true, createdAt: true },
          })
        : null;
    // O Reatribuir é só do Admin (RN07; decisão 316(11)(a)).
    const [publicationPaidAt, reassignment] =
      role === 'admin'
        ? await Promise.all([
            this.publicationPaidAt({ tx, weddingId }),
            this.lastReassignment({ tx, weddingId }),
          ])
        : [null, null];
    // O Dialog da troca do e-mail (RN09): a mesma conta da troca (316(11)(b)).
    const openCancels = await tx.emailChange.findMany({
      where: {
        userId: { in: wedding.memberships.map((membership) => membership.user.id) },
        canceledAt: null,
        cancelExpiresAt: { gt: now },
      },
      orderBy: { cancelExpiresAt: 'asc' },
      select: { userId: true, cancelExpiresAt: true },
    });
    const cancelOf = new Map(openCancels.map((change) => [change.userId, change.cancelExpiresAt]));
    const deletionStates = await deletionStatesOf({
      db: tx,
      userIds: wedding.memberships.map((membership) => membership.user.id),
    });
    const [paid, failures] = await Promise.all([
      tx.payment.count({ where: { weddingId, paidAt: { not: null } } }),
      recentFailedChecks({ db: tx, weddingId, now }),
    ]);
    let block: AdminWeddingGeneral['block'] = null;
    if (wedding.blockedAt) {
      const [blockedBy, log] = await Promise.all([
        wedding.blockedByUserId
          ? tx.user.findUnique({
              where: { id: wedding.blockedByUserId },
              select: { id: true, name: true },
            })
          : null,
        tx.applicationLog.findFirst({
          where: { weddingId, action: 'wedding.blocked' },
          orderBy: { createdAt: 'desc' },
          select: { data: true },
        }),
      ]);
      const reason = (log?.data as { reason?: unknown } | null)?.reason;
      block = {
        blockedAt: wedding.blockedAt,
        blockedBy: blockedBy ? { userId: blockedBy.id, name: blockedBy.name } : null,
        reason: typeof reason === 'string' ? reason : null,
      };
    }
    return {
      ...toRow(wedding),
      createdAt: wedding.createdAt,
      people: wedding.memberships.map(({ role: membershipRole, createdAt: since, user }) => {
        const until = user.accessEmailChangedAt
          ? new Date(user.accessEmailChangedAt.getTime() + RECENT_ACCESS_CHANGE_MS)
          : null;
        return {
          userId: user.id,
          name: user.name,
          email: activeEmail(user),
          role: membershipRole,
          deletionState: deletionStates.get(user.id) ?? null,
          accessChangeLockedUntil: until && until > now ? until : null,
          since,
          accessEmailAdminOnlyUntil: supportChangeAdminOnlyUntil({
            changedAt: user.accessEmailChangedAt,
            cancelExpiresAt: cancelOf.get(user.id) ?? null,
            now,
          }),
        };
      }),
      eventStaff: await this.eventStaff({
        tx,
        weddingId,
        eventDate: wedding.eventDate,
        timezone: wedding.timezone,
        now,
      }),
      accessEmailChange: {
        payerCheck: paid > 0,
        lockedUntil: failedChecksLockedUntil({ failures }),
      },
      publishedAt: wedding.publishedAt,
      graceUntil: day(wedding.graceUntil),
      purgeAt: day(wedding.purgeAt),
      deletionScheduledFor: day(wedding.deletionScheduledFor),
      deletionHold:
        (await deletionHoldsOf({ client: tx, weddingIds: [weddingId], now, backoffice: true })).get(
          weddingId,
        ) ?? null,
      pendingPayment: pending
        ? {
            paymentId: pending.id,
            method: pending.method,
            amountCents: pending.amountCents,
            createdAt: pending.createdAt,
          }
        : null,
      publicationPaidAt,
      reassignment,
      block,
    };
  }

  /** Os removidos e os que caíram não aparecem: ficam no Log (Equipe do evento RN15). */
  private async eventStaff({
    tx,
    weddingId,
    eventDate,
    timezone,
    now,
  }: WeddingRead & {
    eventDate: Date | null;
    timezone: string | null;
    now: Date;
  }): Promise<AdminWeddingGeneral['eventStaff']> {
    const rows = await tx.eventStaffAccess.findMany({
      where: { weddingId, revokedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        email: true,
        status: true,
        expiresAt: true,
        user: { select: { name: true } },
        grantedBy: { select: { name: true, status: true } },
      },
    });
    const window = eventWindow({ eventDate, timezone });
    return rows.flatMap((row) => {
      const situation = eventStaffSituation({ ...row, window, now });
      if (situation === 'expired') return [];
      return [
        {
          id: row.id,
          name: situation === 'accepted' ? (row.user?.name ?? null) : null,
          emailMasked: maskEmail(row.email),
          situation,
          window,
          timezone: timezone ?? DEFAULT_TIMEZONE,
          invitedBy: row.grantedBy?.status === 'deleted' ? null : (row.grantedBy?.name ?? null),
          invitedByAccountDeleted: row.grantedBy?.status === 'deleted',
        },
      ];
    });
  }

  /** O primeiro pagamento da publicação, o mesmo que trava o Reatribuir (RN07). */
  private async publicationPaidAt({ tx, weddingId }: WeddingRead): Promise<Date | null> {
    const payment = await tx.payment.findFirst({
      where: { weddingId, kind: 'publication', paidAt: { not: null } },
      orderBy: { paidAt: 'asc' },
      select: { paidAt: true },
    });
    return payment?.paidAt ?? null;
  }

  /** Do log `wedding.referrer_reassigned`: a mais recente e o nome de quem era antes. */
  private async lastReassignment({
    tx,
    weddingId,
  }: WeddingRead): Promise<AdminWeddingGeneral['reassignment']> {
    const log = await tx.applicationLog.findFirst({
      where: { weddingId, action: 'wedding.referrer_reassigned' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { createdAt: true, data: true },
    });
    if (!log) return null;
    const fromId = (log.data as { fromReferrerId?: unknown } | null)?.fromReferrerId;
    const previous =
      typeof fromId === 'string'
        ? await tx.referrer.findUnique({
            where: { id: fromId },
            select: ROW_SELECT.referrer.select,
          })
        : null;
    const before = referrerOf(previous);
    return {
      at: log.createdAt,
      previousName: before?.name || null,
      previousNameAccountDeleted: before?.accountDeleted ?? false,
    };
  }

  async numbers({ weddingId }: { weddingId: string }): Promise<AdminWeddingNumbers | null> {
    const wedding = await this.db.wedding.findUnique({
      where: { id: weddingId },
      select: { stats: true },
    });
    if (!wedding) return null;
    const stats = wedding.stats;
    return {
      guestsTotal: stats?.guestsTotal ?? 0,
      confirmed: stats?.confirmed ?? 0,
      declined: stats?.declined ?? 0,
      pending: stats?.pending ?? 0,
      adultsConfirmed: stats?.adultsConfirmed ?? 0,
      childrenConfirmed: stats?.childrenConfirmed ?? 0,
      babiesConfirmed: stats?.babiesConfirmed ?? 0,
      partiesPending: stats?.partiesPending ?? 0,
      rsvpPercent: stats && stats.guestsTotal > 0 ? Number(stats.rsvpPercent) : null,
    };
  }

  async guests({
    weddingId,
    page,
  }: {
    weddingId: string;
    page: number;
  }): Promise<Page<AdminWeddingGuest> | null> {
    if (!(await this.exists(weddingId))) return null;
    const where: Prisma.GuestWhereInput = { weddingId };
    const [total, guests] = await Promise.all([
      this.db.guest.count({ where }),
      this.db.guest.findMany({
        where,
        orderBy: [{ party: { name: 'asc' } }, { createdAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * GUESTS_PAGE_SIZE,
        take: GUESTS_PAGE_SIZE,
        // Só grupo e nome (decisão 125(b)): sem contato, resposta nem recado.
        select: {
          id: true,
          name: true,
          deletedAt: true,
          party: { select: { id: true, name: true, deletedAt: true } },
        },
      }),
    ]);
    return {
      items: guests.map((guest) => ({
        guestId: guest.id,
        partyId: guest.party.id,
        partyName: guest.party.name,
        name: guest.name,
        inTrash: guest.deletedAt !== null || guest.party.deletedAt !== null,
      })),
      page,
      pageSize: GUESTS_PAGE_SIZE,
      total,
    };
  }

  async log({
    weddingId,
    page,
    hiddenActionPrefixes = [],
  }: {
    weddingId: string;
    page: number;
    hiddenActionPrefixes?: string[];
  }): Promise<Page<AdminWeddingLogEntry> | null> {
    if (!(await this.exists(weddingId))) return null;
    const where: Prisma.ApplicationLogWhereInput = {
      weddingId,
      ...(hiddenActionPrefixes.length
        ? { NOT: hiddenActionPrefixes.map((prefix) => ({ action: { startsWith: prefix } })) }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.db.applicationLog.count({ where }),
      this.db.applicationLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * LOG_PAGE_SIZE,
        take: LOG_PAGE_SIZE,
      }),
    ]);
    const actors = await loadLogActors({ db: this.db, rows });
    return {
      items: rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        action: row.action,
        actorKind: row.actorKind,
        actorUserId: row.actorUserId,
        entityType: row.entityType,
        entityId: row.entityId,
        data: row.data,
        ipHashShort: row.ipHash ? row.ipHash.slice(0, IP_HASH_SHORT) : null,
        actor: actors.actorOf(row),
      })),
      page,
      pageSize: LOG_PAGE_SIZE,
      total,
    };
  }

  private async exists(weddingId: string): Promise<boolean> {
    return (await this.db.wedding.count({ where: { id: weddingId } })) > 0;
  }
}
