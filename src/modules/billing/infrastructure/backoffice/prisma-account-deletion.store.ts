import { Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type {
  AccountDeletionAccount,
  AccountDeletionOwner,
  AccountDeletionStore,
  AccountDeletionSubject,
  OtherOwnerOfRequester,
  RequestedAccountDeletion,
  RequesterWedding,
} from '@/modules/billing/application/ports/account-deletion.store.port';
import type { AccountDeletionRequestHold } from '@/modules/billing/application/ports/account-deletion-execution.store.port';
import { activeEmail } from '@/shared/kernel/account/active-email';
import { hasInstallmentsToCome } from './installments-to-come';
import { readRequestHolds } from './request-holds';

const day = (value: Date) => value.toISOString().slice(0, 10);
const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] ?? '';

/** Pela conexão do backoffice: o pedido e a marca só são escritos pelas funções. */
@Injectable()
export class PrismaAccountDeletionStore implements AccountDeletionStore {
  constructor(private readonly transaction: BackofficeTransaction) {}

  async account({ userId }: { userId: string }): Promise<AccountDeletionAccount> {
    const user = await this.db().user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, name: true, platformRole: true },
    });
    return { ...user, email: activeEmail(user) };
  }

  async request({
    id,
    userId,
    origin,
    adminUserId,
    reason,
    receivedOn,
    endsOn,
    now,
    successorUserId,
  }: Parameters<AccountDeletionStore['request']>[0]): Promise<RequestedAccountDeletion> {
    const [row] = await this.db().$queryRaw<
      {
        result: string;
        request_id: string | null;
        access_ends_on: Date | null;
        available_at: Date | null;
        wedding_ids: string[] | null;
        other_owners: OtherOwnerOfRequester[] | null;
      }[]
    >`SELECT result, request_id::text AS request_id, access_ends_on, available_at,
             wedding_ids::text[] AS wedding_ids, other_owners
      FROM request_account_deletion(${id}::uuid, ${userId}::uuid,
        ${origin}::account_deletion_origin, ${adminUserId}::uuid, ${reason},
        ${receivedOn}::date, ${endsOn}::date, ${now}::timestamptz, ${successorUserId}::uuid)`;
    switch (row.result) {
      case 'ok':
        return {
          result: 'ok',
          requestId: row.request_id!,
          accessEndsOn: day(row.access_ends_on!),
          weddingIds: row.wedding_ids ?? [],
          otherOwners: row.other_owners ?? [],
        };
      case 'scheduled':
        return { result: 'scheduled', accessEndsOn: day(row.access_ends_on!) };
      case 'recent_access_change':
        return { result: 'recent_access_change', availableAt: row.available_at! };
      case 'not_allowed':
        return { result: 'not_allowed' };
      case 'last_admin':
        return { result: 'last_admin' };
      case 'invalid_successor':
        return { result: 'invalid_successor' };
      default:
        return { result: 'not_found' };
    }
  }

  async cancel({
    userId,
    now,
  }: {
    userId: string;
    now: Date;
  }): Promise<{ result: 'ok'; weddingIds: string[] } | { result: 'none' }> {
    const [row] = await this.db().$queryRaw<{ result: string; wedding_ids: string[] | null }[]>`
      SELECT result, wedding_ids::text[] AS wedding_ids
      FROM cancel_account_deletion(${userId}::uuid, ${now}::timestamptz)`;
    return row.result === 'ok'
      ? { result: 'ok', weddingIds: row.wedding_ids ?? [] }
      : { result: 'none' };
  }

  async pendingPaymentIds({ weddingIds }: { weddingIds: string[] }): Promise<string[]> {
    if (!weddingIds.length) return [];
    // Depois dos Weddings (já travados pela função), os Payments em ordem de id.
    const rows = await this.db().$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM payments
      WHERE wedding_id = ANY (${weddingIds}::uuid[]) AND status = 'pending'
      ORDER BY id FOR UPDATE`;
    return rows.map((row) => row.id);
  }

  async requesterWeddings({
    userId,
    markedWeddingIds,
  }: {
    userId: string;
    markedWeddingIds: string[];
  }): Promise<RequesterWedding[]> {
    const weddings = await this.db().wedding.findMany({
      where: {
        status: { not: 'purged' },
        OR: [
          { id: { in: markedWeddingIds } },
          { memberships: { some: { userId, role: 'owner', removedAt: null } } },
        ],
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        deletionScheduledFor: true,
        partners: { orderBy: { slot: 'asc' }, select: { displayName: true } },
      },
    });
    return weddings.map((wedding) => ({
      weddingId: wedding.id,
      couple: wedding.partners.map((partner) => firstName(partner.displayName)).join(' e '),
      deletionDate: wedding.deletionScheduledFor ? day(wedding.deletionScheduledFor) : null,
    }));
  }

  holds({
    requestId,
    now,
  }: {
    requestId: string;
    now: Date;
  }): Promise<AccountDeletionRequestHold[]> {
    return readRequestHolds({ db: this.db(), requestId, now });
  }

  async users({ userIds }: { userIds: string[] }): Promise<AccountDeletionOwner[]> {
    const users = await this.db().user.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        accountDeletionRequests: {
          where: { status: { in: ['scheduled', 'waiting_lock'] } },
          select: { accessEndsOn: true },
        },
      },
    });
    return users.flatMap((user) =>
      user.email
        ? [
            {
              userId: user.id,
              email: user.email,
              firstName: firstName(user.name),
              blocked: user.status !== 'active',
              accessEndsOn: user.accountDeletionRequests[0]
                ? day(user.accountDeletionRequests[0].accessEndsOn)
                : null,
            },
          ]
        : [],
    );
  }

  async installmentsToCome({ userId }: { userId: string }): Promise<boolean> {
    return hasInstallmentsToCome({ db: this.db(), userId });
  }

  async log({
    action,
    userId,
    actorUserId,
    data,
    now,
  }: Parameters<AccountDeletionStore['log']>[0]): Promise<void> {
    await this.db().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action,
        actorKind: 'user',
        actorUserId: actorUserId ?? userId,
        entityType: 'user',
        entityId: userId,
        ...(data ? { data } : {}),
      },
    });
  }

  async subject({ userId }: { userId: string }): Promise<AccountDeletionSubject | null> {
    const user = await this.db().user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        status: true,
        platformRole: true,
        referrer: { select: { taxIdType: true, taxIdHash: true } },
      },
    });
    if (!user) return null;
    const owned = await this.db().membership.findMany({
      where: { userId, role: 'owner', removedAt: null, wedding: { status: { not: 'purged' } } },
      orderBy: { weddingId: 'asc' },
      select: { weddingId: true },
    });
    return {
      userId: user.id,
      email: user.email,
      status: user.status,
      platformRole: user.platformRole,
      ownedWeddingIds: owned.map((membership) => membership.weddingId),
      referrer: user.referrer,
    };
  }

  async payerLast4s({ weddingId }: { weddingId: string }): Promise<string[]> {
    const payments = await this.db().payment.findMany({
      where: { weddingId, paidAt: { not: null } },
      select: { payerTaxIdLast4: true },
    });
    return payments.map((payment) => payment.payerTaxIdLast4);
  }

  async logChecksFailed({
    userId,
    adminUserId,
    now,
  }: {
    userId: string;
    adminUserId: string;
    now: Date;
  }): Promise<void> {
    await this.db().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action: 'user.deletion_checks_failed',
        actorKind: 'user',
        actorUserId: adminUserId,
        entityType: 'user',
        entityId: userId,
        data: { role: 'admin' },
      },
    });
  }

  async openAdminRequestAlert({
    userId,
    requestId,
    adminUserId,
  }: {
    userId: string;
    requestId: string;
    adminUserId: string;
  }): Promise<void> {
    await this.db().$executeRaw`
      INSERT INTO alerts (id, type, user_id, entity_type, entity_id, data)
      VALUES (${uuidV7()}::uuid, 'data_subject_request_by_admin'::alert_type, ${userId}::uuid,
              'user', ${userId},
              ${JSON.stringify({ requestId, byUserId: adminUserId })}::jsonb)
      ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open' DO UPDATE
        SET data = EXCLUDED.data`;
  }

  private db() {
    return this.transaction.client();
  }
}
