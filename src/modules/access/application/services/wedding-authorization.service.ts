import { Inject, Injectable } from '@nestjs/common';
import { SupportContext } from '@/shared/database/support-context';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import {
  WeddingActionForbiddenError,
  WeddingNotFoundError,
} from '@/modules/access/domain/access.errors';
import {
  canManageSiteIdentity,
  eventDayAllows,
  eventStaffAllows,
  roleAllows,
  type MembershipRole,
  type WeddingAction,
} from '@/modules/access/domain/weddings/wedding-authorization';
import {
  MEMBERSHIP_READER,
  type MembershipReader,
} from '@/modules/access/application/ports/membership-reader.port';
import {
  PLANNER_PROFILES,
  type PlannerProfiles,
} from '@/modules/access/application/ports/planner-profiles.port';

/**
 * Autorização central: can({ userId, weddingId, action }) (Parecer, CTO r3 item
 * 3; decisão 153). Os casos de uso chamam esta porta; a RLS é a segunda barreira.
 */
@Injectable()
export class WeddingAuthorization {
  constructor(
    @Inject(MEMBERSHIP_READER) private readonly memberships: MembershipReader,
    @Inject(PLANNER_PROFILES) private readonly plannerProfiles: PlannerProfiles,
    private readonly support: SupportContext,
    private readonly tenant: TenantTransaction,
  ) {}

  /**
   * O papel na requisição: no Ver como o casal, o staff vê o casamento da
   * sessão como a colaboradora (Backoffice - acesso RN08: a Cobrança sem
   * valores; a escrita já parou no guard).
   */
  private async roleOf({ userId, weddingId }: { userId: string; weddingId: string }) {
    if (this.support.forWedding(weddingId)) return 'collaborator' as const;
    return this.memberships.activeRole({ userId, weddingId });
  }

  /**
   * A ação `manage_site_identity` (Dados básicos RN04): depende do papel, do
   * perfil de indicador e de o casamento ter dono ativo. Sem vínculo, false.
   */
  async canManageSiteIdentity({
    userId,
    weddingId,
  }: {
    userId: string;
    weddingId: string;
  }): Promise<boolean> {
    if (this.support.forWedding(weddingId)) return false;
    const role = await this.roleOf({ userId, weddingId });
    if (role === null) return false;
    if (role === 'owner') return true;
    const origin = await this.memberships.weddingOrigin({ weddingId });
    return canManageSiteIdentity({
      role,
      referrerKind: await this.plannerProfiles.referrerKind({ userId }),
      hasActiveOwner: await this.memberships.hasActiveOwner({ weddingId }),
      createdByMe: origin?.createdByUserId === userId,
      referralSource: origin?.referralSource ?? null,
    });
  }

  /**
   * A ação do Dia do evento para quem tem vínculo (Mapa de mesas RN01): sem
   * vínculo, 404; com o papel sem a ação, ou sendo vendedor, 403. No Ver como o
   * casal o staff vê como a colaboradora. Na transação da equipe do evento vale
   * a lista dela (Equipe do evento RN07).
   */
  async requireEventDay({
    userId,
    weddingId,
    action,
  }: {
    userId: string;
    weddingId: string;
    action: WeddingAction;
  }): Promise<MembershipRole | 'event_staff'> {
    if (this.tenant.isEventStaffOf(weddingId)) {
      if (!eventStaffAllows({ action })) throw new WeddingActionForbiddenError();
      return 'event_staff';
    }
    const role = await this.require({ userId, weddingId, action });
    const referrerKind =
      role === 'owner' || this.support.forWedding(weddingId)
        ? null
        : await this.plannerProfiles.referrerKind({ userId });
    if (!eventDayAllows({ role, referrerKind, action })) throw new WeddingActionForbiddenError();
    return role;
  }

  async can({
    userId,
    weddingId,
    action,
  }: {
    userId: string;
    weddingId: string;
    action: WeddingAction;
  }): Promise<boolean> {
    const role = await this.roleOf({ userId, weddingId });
    return role !== null && roleAllows({ role, action });
  }

  /**
   * Exige a ação: sem vínculo, WeddingNotFoundError (404, RN01); com vínculo e
   * sem permissão, WeddingActionForbiddenError (403). Devolve o papel.
   */
  /** O papel da pessoa quando ela pode a ação; senão, nulo (sem lançar). */
  async allowedRole({
    userId,
    weddingId,
    action,
  }: {
    userId: string;
    weddingId: string;
    action: WeddingAction;
  }): Promise<MembershipRole | null> {
    const role = await this.roleOf({ userId, weddingId });
    return role !== null && roleAllows({ role, action }) ? role : null;
  }

  async require({
    userId,
    weddingId,
    action,
  }: {
    userId: string;
    weddingId: string;
    action: WeddingAction;
  }): Promise<MembershipRole> {
    const role = await this.roleOf({ userId, weddingId });
    if (role === null) throw new WeddingNotFoundError();
    if (!roleAllows({ role, action })) throw new WeddingActionForbiddenError();
    return role;
  }
}
