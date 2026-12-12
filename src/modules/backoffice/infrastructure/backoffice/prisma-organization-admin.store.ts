import { Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type {
  OrganizationAdminStore,
  OrganizationAdminView,
  OwnerAssignment,
} from '@/modules/backoffice/application/ports/organization-admin.store.port';

/** Pela conexão do backoffice; o papel só muda pela função do banco. */
@Injectable()
export class PrismaOrganizationAdminStore implements OrganizationAdminStore {
  constructor(private readonly transaction: BackofficeTransaction) {}

  async view({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<OrganizationAdminView | null> {
    const organization = await this.db().organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        name: true,
        members: {
          where: { removedAt: null },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            userId: true,
            role: true,
            user: { select: { name: true, email: true, status: true } },
          },
        },
      },
    });
    if (!organization) return null;
    // Quem já saiu (a conta excluída) não é opção nem dona.
    const members = organization.members.filter((member) => member.user.status !== 'deleted');
    return {
      id: organization.id,
      name: organization.name,
      hasOwner: members.some((member) => member.role === 'owner'),
      members: members.map((member) => ({
        userId: member.userId,
        name: member.user.name,
        email: member.user.email,
        role: member.role,
      })),
    };
  }

  async assign({
    organizationId,
    userId,
    adminUserId,
    reason,
    now,
  }: Parameters<OrganizationAdminStore['assign']>[0]): Promise<OwnerAssignment> {
    const [row] = await this.db().$queryRaw<{ result: OwnerAssignment }[]>`
      SELECT assign_organization_owner(${organizationId}::uuid, ${userId}::uuid) AS result`;
    if (row.result !== 'ok') return row.result;
    await this.db().alert.updateMany({
      where: {
        type: 'organization_without_owner',
        entityType: 'organization',
        entityId: organizationId,
        status: 'open',
      },
      data: { status: 'resolved', resolvedByUserId: adminUserId, resolvedAt: now },
    });
    await this.db().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action: 'organization.owner_assigned',
        actorKind: 'user',
        actorUserId: adminUserId,
        entityType: 'organization',
        entityId: organizationId,
        data: { userId, reason },
      },
    });
    return 'ok';
  }

  private db() {
    return this.transaction.client();
  }
}
