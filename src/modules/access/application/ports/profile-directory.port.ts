import type { ProfileKind } from '@/modules/access/domain/sessions/authenticated-session';

/** Um vínculo ativo da pessoa, como os cartões da Seleção de perfil mostram (decisão 174). */
export interface MembershipSummary {
  weddingId: string;
  role: 'owner' | 'collaborator';
  /** Primeiros nomes dos noivos ("Ana & Marcos"; decisões 163 e 177). */
  weddingName: string;
  eventDate: Date | null;
  city: string;
  state: string;
  /**
   * O fuso IANA do casamento, para as datas com hora e o "hoje" das faixas
   * (decisões 263(2) e 316(6)).
   */
  timezone: string;
  /**
   * O ciclo de vida do casamento (Data de saída do ar RN06; decisão 231): de
   * onde saem as faixas e o selo da Topbar. Datas em AAAA-MM-DD.
   */
  lifecycle: WeddingLifecycle;
}

import type { DeletionHold } from '@/shared/kernel/account/deletion-hold';
export type { DeletionHold };

export interface WeddingLifecycle {
  status: string;
  /** Casamento bloqueado (Casamento bloqueado RN07): a faixa do bloqueio. */
  blocked: boolean;
  endDate: string | null;
  graceUntil: string | null;
  expiredAt: string | null;
  /** Até onde está pago: a faixa do caso B fora de Pagamentos (decisões 293(5) e 296(2)). */
  paidThrough: string | null;
  deletionScheduledFor: string | null;
  /** A exclusão agendada vem da conta da pessoa dona (`account`) ou do casal (`wedding`). */
  deletionSource: 'account' | 'wedding' | null;
  /** Esperando uma trava: a data de exclusão já passou (S2). */
  deletionHold: DeletionHold | null;
}

export interface AccountOverview {
  memberships: MembershipSummary[];
  profiles: ProfileKind[];
  /** Com perfil de cerimonialista: a assessoria e quantos casamentos (decisão 174). */
  planner: { organization: string; weddingsCount: number } | null;
  /** `balanceCents`: o saldo guardado, só do vendedor (484(7)); nulo na cerimonialista. */
  referrer: {
    kind: 'planner' | 'seller';
    referralCode: string;
    balanceCents: number | null;
  } | null;
}

/** Perfis da pessoa (RN14 de Login): casal, cerimonialista ou vendedor. */
export interface ProfileDirectory {
  listProfiles({ userId }: { userId: string }): Promise<ProfileKind[]>;
  overview({ userId }: { userId: string }): Promise<AccountOverview>;
}

export const PROFILE_DIRECTORY = Symbol('ProfileDirectory');
