import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import {
  NotAnOrganizationMemberError,
  OrganizationHasOwnerError,
  OrganizationNotFoundError,
} from '@/modules/backoffice/domain/backoffice.errors';
import {
  ORGANIZATION_ADMIN_STORE,
  type OrganizationAdminStore,
  type OrganizationAdminView,
} from './ports/organization-admin.store.port';

/**
 * A assessoria que ficou sem dona porque a dona excluiu a conta sem indicar sucessora (Conta
 * 484(15)(B)): o Alert vai ao Admin, que vê os membros e indica a nova dona. Ninguém é
 * promovido sozinho: a gestão e o dinheiro iriam a quem ninguém escolheu.
 */
@Injectable()
export class OrganizationAdmin {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(ORGANIZATION_ADMIN_STORE) private readonly store: OrganizationAdminStore,
  ) {}

  async view({ organizationId }: { organizationId: string }): Promise<OrganizationAdminView> {
    const view = await this.transaction.run(() => this.store.view({ organizationId }));
    if (!view) throw new OrganizationNotFoundError();
    return view;
  }

  async assignOwner({
    organizationId,
    userId,
    adminUserId,
    reason,
    now,
  }: {
    organizationId: string;
    userId: string;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<void> {
    const result = await this.transaction.run(() =>
      this.store.assign({ organizationId, userId, adminUserId, reason, now }),
    );
    if (result === 'not_found') throw new OrganizationNotFoundError();
    if (result === 'has_owner') throw new OrganizationHasOwnerError();
    if (result === 'not_member') throw new NotAnOrganizationMemberError();
  }
}
