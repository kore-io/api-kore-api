import { Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type {
  AppliedEmailChange,
  CanceledEmailChange,
  CanceledWeddingKey,
  EmailChangeAccount,
  EmailChangeStore,
  OpenEmailChangeRequest,
} from '@/modules/access/application/ports/email-change-store.port';
import { activeEmail } from '@/shared/kernel/account/active-email';

/** Pela conexão do backoffice; as tabelas da troca só são escritas pelas funções. */
@Injectable()
export class PrismaEmailChangeStore implements EmailChangeStore {
  constructor(private readonly transaction: BackofficeTransaction) {}

  async lockUser({ userId }: { userId: string }): Promise<void> {
    await this.db()
      .$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`email_change:${userId}`}, 0))`;
  }

  async account({ userId }: { userId: string }): Promise<EmailChangeAccount> {
    const user = await this.db().user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, name: true, platformRole: true },
    });
    return { ...user, email: activeEmail(user) };
  }

  async lastOwnChangeAt({ userId }: { userId: string }): Promise<Date | null> {
    const change = await this.db().emailChange.findFirst({
      where: { userId },
      orderBy: { changedAt: 'desc' },
      select: { changedAt: true },
    });
    return change?.changedAt ?? null;
  }

  async requestTimesSince({ userId, since }: { userId: string; since: Date }): Promise<Date[]> {
    const rows = await this.db().emailChangeRequest.findMany({
      where: { userId, createdAt: { gte: since } },
      select: { createdAt: true },
    });
    return rows.map((row) => row.createdAt);
  }

  async isTaken({
    email,
    userId,
    now,
  }: {
    email: string;
    userId: string;
    now: Date;
  }): Promise<boolean> {
    const [row] = await this.db().$queryRaw<{ taken: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM users WHERE email = ${email}::citext AND id <> ${userId}::uuid)
        OR email_is_reserved(${email}::citext, ${now}::timestamptz, NULL) AS taken`;
    return row.taken;
  }

  async createRequest({
    id,
    userId,
    newEmail,
    codeHash,
    expiresAt,
    now,
  }: Parameters<EmailChangeStore['createRequest']>[0]): Promise<void> {
    await this.db().$queryRaw`
      SELECT 1 FROM create_email_change_request(${id}::uuid, ${userId}::uuid,
        ${newEmail}::citext, ${codeHash}, ${expiresAt}::timestamptz, ${now}::timestamptz)`;
  }

  openRequest({ userId }: { userId: string }): Promise<OpenEmailChangeRequest | null> {
    return this.db().emailChangeRequest.findFirst({
      where: { userId, consumedAt: null, invalidatedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, codeHash: true, expiresAt: true, consumedAt: true, invalidatedAt: true },
    });
  }

  async failAttempt({
    requestId,
    max,
    now,
  }: {
    requestId: string;
    max: number;
    now: Date;
  }): Promise<number> {
    const [row] = await this.db().$queryRaw<{ attempts: number }[]>`
      SELECT fail_email_change_attempt(${requestId}::uuid, ${max}::int,
                                       ${now}::timestamptz) AS attempts`;
    return row.attempts;
  }

  async apply({
    id,
    requestId,
    userId,
    sessionId,
    cancelTokenHash,
    now,
  }: Parameters<EmailChangeStore['apply']>[0]): Promise<AppliedEmailChange> {
    const [row] = await this.db().$queryRaw<
      {
        result: AppliedEmailChange['result'];
        old_email: string;
        new_email: string;
        wedding_ids: string[];
        revoked_invitations: { invitedByUserId: string }[];
        cancel_expires_at: Date;
      }[]
    >`SELECT result, old_email, new_email, wedding_ids::text[] AS wedding_ids,
             revoked_invitations, cancel_expires_at
      FROM apply_own_email_change(${id}::uuid, ${requestId}::uuid, ${userId}::uuid,
        ${sessionId}::uuid, ${cancelTokenHash}, ${now}::timestamptz)`;
    if (row.result !== 'ok') return { result: row.result };
    const inviters = await this.db().user.findMany({
      where: { id: { in: row.revoked_invitations.map((item) => item.invitedByUserId) } },
      select: { id: true, email: true, name: true },
    });
    return {
      result: 'ok',
      oldEmail: row.old_email,
      newEmail: row.new_email,
      cancelExpiresAt: row.cancel_expires_at,
      weddingIds: row.wedding_ids,
      revokedInvitations: row.revoked_invitations.flatMap((item) => {
        const inviter = inviters.find((user) => user.id === item.invitedByUserId);
        return inviter?.email ? [{ to: inviter.email, inviterName: inviter.name }] : [];
      }),
    };
  }

  async cancel({
    tokenHash,
    alertId,
    now,
  }: {
    tokenHash: string;
    alertId: string;
    now: Date;
  }): Promise<CanceledEmailChange> {
    const [row] = await this.db().$queryRaw<
      {
        result: CanceledEmailChange['result'];
        user_id: string;
        wedding_keys: CanceledWeddingKey[];
        referrer_key_canceled: boolean;
        deletion_canceled: boolean;
      }[]
    >`SELECT result, user_id::text AS user_id, wedding_keys, referrer_key_canceled,
             deletion_canceled
      FROM cancel_email_change(${tokenHash}, ${now}::timestamptz, ${alertId}::uuid)`;
    if (row.result !== 'ok') return { result: row.result };
    return {
      result: 'ok',
      userId: row.user_id,
      weddingKeys: row.wedding_keys,
      referrerKeyCanceled: row.referrer_key_canceled,
      deletionCanceled: row.deletion_canceled,
    };
  }

  async log({
    action,
    userId,
    data,
    ipHash,
    now,
  }: Parameters<EmailChangeStore['log']>[0]): Promise<void> {
    await this.db().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action,
        actorKind: 'user',
        actorUserId: userId,
        entityType: 'user',
        entityId: userId,
        data,
        ipHash,
      },
    });
  }

  private db() {
    return this.transaction.client();
  }
}
