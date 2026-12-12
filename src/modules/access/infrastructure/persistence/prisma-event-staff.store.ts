import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/shared/database/prisma.service';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  EventStaffAccount,
  EventStaffInvitation,
  EventStaffRevocation,
  EventStaffRow,
  EventStaffStore,
  EventStaffWedding,
} from '@/modules/access/application/ports/event-staff-store.port';
import { activeEmail } from '@/shared/kernel/account/active-email';

type Json = Omit<EventStaffInvitation, 'expiresAt' | 'revokedAt' | 'eventDate'> & {
  expiresAt: string;
  revokedAt: string | null;
  eventDate: string | null;
};

/**
 * Na transação da requisição, com a RLS. O convite sem sessão sai pela função
 * SECURITY DEFINER. As leituras escolhem as colunas: o Ver como o casal não lê o
 * hash do token.
 */
@Injectable()
export class PrismaEventStaffStore implements EventStaffStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantTransaction,
  ) {}

  private db() {
    return this.tenant.optionalClient() ?? this.prisma;
  }

  async lockWedding({ weddingId }: { weddingId: string }): Promise<void> {
    await this.tenant.client()
      .$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`wedding:${weddingId}`}, 0))`;
  }

  async lockSender({ userId }: { userId: string }): Promise<void> {
    await this.tenant.client()
      .$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`event_staff_invites:${userId}`}, 0))`;
  }

  wedding({ weddingId }: { weddingId: string }): Promise<EventStaffWedding> {
    return this.tenant.client().wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: {
        eventDate: true,
        timezone: true,
        partners: {
          select: { slot: true, displayName: true, userId: true },
          orderBy: { slot: 'asc' },
        },
      },
    });
  }

  list({ weddingId }: { weddingId: string }): Promise<EventStaffRow[]> {
    return this.tenant.client().eventStaffAccess.findMany({
      where: { weddingId, revokedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        userId: true,
        email: true,
        status: true,
        expiresAt: true,
        acceptedAt: true,
      },
    });
  }

  async names({ weddingId }: { weddingId: string }) {
    const rows = await this.tenant.client().$queryRaw<
      { id: string; name: string | null; invitedBy: string | null; deleted: boolean }[]
    >`SELECT access_id::text AS id, name, granted_by_name AS "invitedBy",
             granted_by_deleted AS deleted
      FROM event_staff_names(${weddingId}::uuid)`;
    return new Map(
      rows.map(({ id, name, invitedBy, deleted }) => [
        id,
        { name, invitedBy: deleted ? null : invitedBy, invitedByAccountDeleted: deleted },
      ]),
    );
  }

  async inviterMemberships({ weddingId }: { weddingId: string }): Promise<Map<string, string>> {
    const db = this.tenant.client();
    const members = await db.membership.findMany({
      where: { weddingId, removedAt: null },
      select: { id: true, userId: true },
    });
    const byUser = new Map(members.map(({ id, userId }) => [userId, id]));
    const accesses = await db.eventStaffAccess.findMany({
      where: { weddingId, revokedAt: null },
      select: { id: true, grantedByUserId: true },
    });
    return new Map(
      accesses.flatMap(({ id, grantedByUserId }) => {
        const membershipId = grantedByUserId ? byUser.get(grantedByUserId) : undefined;
        return membershipId ? [[id, membershipId] as const] : [];
      }),
    );
  }

  async suggestions(): Promise<string[]> {
    const rows = await this.tenant.client().$queryRaw<{ email: string }[]>`
      SELECT email FROM event_staff_suggestions() AS email`;
    return rows.map(({ email }) => email);
  }

  async accountName({ userId }: { userId: string }): Promise<string | null> {
    const user = await this.tenant.client().user.findUnique({
      where: { id: userId },
      select: { name: true },
    });
    return user?.name ?? null;
  }

  async memberHasEmail({
    weddingId,
    email,
  }: {
    weddingId: string;
    email: string;
  }): Promise<boolean> {
    const found = await this.tenant.client().membership.findFirst({
      where: { weddingId, removedAt: null, user: { email } },
      select: { id: true },
    });
    return found !== null;
  }

  sendsSince({ userId, since }: { userId: string; since: Date }): Promise<number> {
    return this.tenant.client().eventStaffInviteSend.count({
      where: { senderUserId: userId, createdAt: { gte: since } },
    });
  }

  async recordSend({ id, weddingId, userId, now }: Parameters<EventStaffStore['recordSend']>[0]) {
    await this.tenant.client().eventStaffInviteSend.createMany({
      data: [{ id, weddingId, senderUserId: userId, createdAt: now }],
    });
  }

  async insert({ now, ...access }: Parameters<EventStaffStore['insert']>[0]): Promise<void> {
    await this.tenant.client().eventStaffAccess.createMany({
      data: [{ ...access, createdAt: now, updatedAt: now }],
    });
  }

  async replaceToken({
    id,
    tokenHash,
    expiresAt,
    now,
  }: Parameters<EventStaffStore['replaceToken']>[0]): Promise<void> {
    await this.tenant.client().eventStaffAccess.updateMany({
      where: { id, revokedAt: null },
      data: { tokenHash, expiresAt, updatedAt: now },
    });
  }

  async revoke({
    ids,
    reason,
    now,
  }: {
    ids: readonly string[];
    reason: EventStaffRevocation;
    now: Date;
  }): Promise<void> {
    await this.tenant.client().eventStaffAccess.updateMany({
      where: { id: { in: [...ids] }, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason, updatedAt: now },
    });
  }

  idsInvitedBy({ weddingId, userId }: { weddingId: string; userId: string }): Promise<string[]> {
    return this.ids({ weddingId, grantedByUserId: userId });
  }

  idsOfPerson({
    weddingId,
    userId,
    email,
  }: {
    weddingId: string;
    userId: string;
    email: string;
  }): Promise<string[]> {
    return this.ids({ weddingId, OR: [{ userId }, { email }] });
  }

  private async ids(where: {
    weddingId: string;
    grantedByUserId?: string;
    OR?: ({ userId: string } | { email: string })[];
  }): Promise<string[]> {
    const rows = await this.tenant.client().eventStaffAccess.findMany({
      where: { ...where, revokedAt: null },
      select: { id: true },
    });
    return rows.map(({ id }) => id);
  }

  async invitationByToken({
    tokenHash,
  }: {
    tokenHash: string;
  }): Promise<EventStaffInvitation | null> {
    const [row] = await this.db().$queryRaw<[{ invitation: Json | null }]>`
      SELECT event_staff_invitation_by_token(${tokenHash}) AS invitation`;
    const found = row.invitation;
    if (!found) return null;
    return {
      ...found,
      expiresAt: new Date(found.expiresAt),
      revokedAt: found.revokedAt ? new Date(found.revokedAt) : null,
      eventDate: found.eventDate ? new Date(`${found.eventDate}T00:00:00Z`) : null,
    };
  }

  async account({ userId }: { userId: string }): Promise<EventStaffAccount | null> {
    const user = await this.db().user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, termsVersion: true, eventStaffTermsVersion: true },
    });
    if (!user) return null;
    const { eventStaffTermsVersion, ...account } = user;
    return {
      ...account,
      email: activeEmail(account),
      confidentialityVersion: eventStaffTermsVersion,
    };
  }

  async isMember({ weddingId, userId }: { weddingId: string; userId: string }): Promise<boolean> {
    const found = await this.tenant.client().membership.findFirst({
      where: { weddingId, userId, removedAt: null },
      select: { id: true },
    });
    return found !== null;
  }

  async recordTerms({
    userId,
    termsVersion,
    confidentialityVersion,
    now,
  }: Parameters<EventStaffStore['recordTerms']>[0]): Promise<void> {
    if (!termsVersion && !confidentialityVersion) return;
    await this.tenant.client().user.updateMany({
      where: { id: userId },
      data: {
        ...(termsVersion ? { termsVersion, termsAcceptedAt: now } : {}),
        ...(confidentialityVersion
          ? { eventStaffTermsVersion: confidentialityVersion, eventStaffTermsAcceptedAt: now }
          : {}),
      },
    });
  }

  async accept({ tokenHash, now }: { tokenHash: string; now: Date }) {
    const [row] = await this.tenant.client().$queryRaw<
      [{ accepted: { id: string; replaced: string[] } | null }]
    >`SELECT accept_event_staff_invitation(${tokenHash}, ${now}::timestamptz) AS accepted`;
    return row.accepted;
  }
}
