import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  DataExportContent,
  OwnDataExport,
} from '@/modules/access/application/ports/own-data-export.port';

/** Na transação da requisição, com a RLS ligada: só o que é da própria pessoa aparece. */
@Injectable()
export class PrismaOwnDataExport implements OwnDataExport {
  constructor(private readonly tenant: TenantTransaction) {}

  async open({ tokenHash, now }: Parameters<OwnDataExport['open']>[0]) {
    const [row] = await this.tenant.client().$queryRaw<
      { result: 'ok' | 'expired' | 'not_found' }[]
    >`
      SELECT data_export_open(${tokenHash}, ${now}::timestamptz) AS result`;
    return row.result;
  }

  async content({ userId }: { userId: string }): Promise<DataExportContent> {
    const db = this.tenant.client();
    const user = await db.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        createdAt: true,
        lastLoginAt: true,
        lastEmailLoginAt: true,
        emailIssue: true,
        emailIssueAt: true,
        termsVersion: true,
        termsAcceptedAt: true,
        eventStaffTermsVersion: true,
        eventStaffTermsAcceptedAt: true,
      },
    });
    const [identities, memberships, staff, referrer, organizations] = await Promise.all([
      db.authIdentity.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { provider: true, createdAt: true },
      }),
      db.membership.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          weddingId: true,
          role: true,
          createdAt: true,
          removedAt: true,
          wedding: { select: { slug: true } },
        },
      }),
      db.eventStaffAccess.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          weddingId: true,
          status: true,
          createdAt: true,
          acceptedAt: true,
          revokedAt: true,
        },
      }),
      db.referrer.findUnique({
        where: { userId },
        select: {
          kind: true,
          referralCode: true,
          status: true,
          ratePercent: true,
          planner: { select: { creditName: true, phone: true, whatsapp: true, cities: true } },
        },
      }),
      db.organizationMember.findMany({
        where: { userId, removedAt: null },
        orderBy: { createdAt: 'asc' },
        select: {
          organizationId: true,
          role: true,
          createdAt: true,
          organization: { select: { name: true } },
        },
      }),
    ]);
    // O documento cifrado só sai pela função da própria pessoa (a coluna não é do app).
    const [payout] = referrer
      ? await db.$queryRaw<
          { tax_id_type: 'cpf' | 'cnpj' | null; tax_id_encrypted: string | null }[]
        >`
          SELECT tax_id_type, tax_id_encrypted FROM my_referrer_payout_data()`
      : [];
    return {
      account: user,
      loginMethods: identities,
      weddings: memberships.map((m) => ({
        weddingId: m.weddingId,
        slug: m.wedding?.slug ?? null,
        role: m.role,
        since: m.createdAt,
        leftAt: m.removedAt,
      })),
      eventStaff: staff.map((s) => ({
        weddingId: s.weddingId,
        status: s.status,
        grantedAt: s.createdAt,
        acceptedAt: s.acceptedAt,
        revokedAt: s.revokedAt,
      })),
      referrer: referrer
        ? {
            ...referrer,
            taxIdType: payout?.tax_id_type ?? null,
            taxIdEncrypted: payout?.tax_id_encrypted ?? null,
          }
        : null,
      organizations: organizations.map((o) => ({
        organizationId: o.organizationId,
        name: o.organization.name,
        role: o.role,
        since: o.createdAt,
      })),
    };
  }
}
