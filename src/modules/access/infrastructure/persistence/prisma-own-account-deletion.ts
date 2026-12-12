import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type { OwnAccountDeletion } from '@/modules/access/application/ports/own-account-deletion.port';
import {
  coupleNames,
  type InvitationPartner,
} from '@/modules/access/domain/invitations/invitation-acceptance';

/**
 * Na transação da requisição, com a RLS ligada: a tabela só mostra o pedido da
 * própria pessoa, e o pedido do outro dono chega pela função de leitura (S3).
 */
@Injectable()
export class PrismaOwnAccountDeletion implements OwnAccountDeletion {
  constructor(private readonly tenant: TenantTransaction) {}

  async current({ userId }: { userId: string }) {
    const db = this.tenant.client();
    const request = await db.accountDeletionRequest.findFirst({
      where: { userId, status: { in: ['scheduled', 'waiting_lock'] } },
      select: { requestedAt: true, accessEndsOn: true },
    });
    if (!request) return null;
    const sole = await db.$queryRaw<{ id: string }[]>`
      SELECT account_deletion_sole_owner_weddings()::text AS id`;
    const weddings = await db.wedding.findMany({
      where: { id: { in: sole.map((row) => row.id) } },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        partners: { select: { slot: true, displayName: true, title: true, userId: true } },
      },
    });
    return {
      requestedAt: request.requestedAt,
      accessEndsOn: request.accessEndsOn.toISOString().slice(0, 10),
      soleOwnerAfterCancel: weddings.map((wedding) => ({
        weddingId: wedding.id,
        name: coupleNames({ partners: wedding.partners as InvitationPartner[] }),
      })),
    };
  }
}
