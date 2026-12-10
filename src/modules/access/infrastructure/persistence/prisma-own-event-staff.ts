import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/shared/database/prisma.service';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  OwnEventStaff,
  OwnEventStaffAccess,
} from '@/modules/access/application/ports/own-event-staff.port';

const day = (value: string | null) => (value ? new Date(`${value}T00:00:00Z`) : null);

/** Pelas funções SECURITY DEFINER: a pessoa não lê o casamento por tabela. */
@Injectable()
export class PrismaOwnEventStaff implements OwnEventStaff {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantTransaction,
  ) {}

  async mine(): Promise<OwnEventStaffAccess[]> {
    type Row = Omit<OwnEventStaffAccess, 'eventDate'> & { eventDate: string | null };
    const [row] = await this.tenant.client().$queryRaw<[{ accesses: Row[] }]>`
      SELECT event_staff_my_accesses() AS accesses`;
    return row.accesses.map((access) => ({ ...access, eventDate: day(access.eventDate) }));
  }

  async staffOnlyHistory({ userId }: { userId: string }) {
    type Row = { eventDate: string | null; timezone: string | null; revokedAt: string | null };
    const [row] = await this.prisma.$queryRaw<[{ history: Row[] | null }]>`
      SELECT event_staff_only_history(${userId}::uuid) AS history`;
    return (row.history ?? []).map(({ eventDate, timezone, revokedAt }) => ({
      eventDate: day(eventDate),
      timezone,
      revokedAt: revokedAt ? new Date(revokedAt) : null,
    }));
  }
}
