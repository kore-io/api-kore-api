export interface OrganizationAdminView {
  id: string;
  name: string;
  hasOwner: boolean;
  members: {
    userId: string;
    name: string | null;
    email: string | null;
    role: 'owner' | 'member' | 'event_staff';
  }[];
}

export type OwnerAssignment = 'ok' | 'not_found' | 'has_owner' | 'not_member';

/**
 * A assessoria sem dona, que o Admin resolve (Conta 484(15)(B)). Na transação do backoffice;
 * quem muda o papel é a função do banco, que trava a assessoria.
 */
export interface OrganizationAdminStore {
  view(input: { organizationId: string }): Promise<OrganizationAdminView | null>;
  /** Passa o membro a dona, fecha o Alert aberto da assessoria e deixa o log. */
  assign(input: {
    organizationId: string;
    userId: string;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<OwnerAssignment>;
}

export const ORGANIZATION_ADMIN_STORE = Symbol('OrganizationAdminStore');
