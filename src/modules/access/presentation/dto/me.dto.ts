import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import type { Me } from '@/modules/access/application/sessions/get-me.use-case';
import type {
  PlatformRole,
  ProfileKind,
} from '@/modules/access/domain/sessions/authenticated-session';
import { DeletionHoldResponse } from './deletion-hold.dto';
import { PROFILE_KINDS } from '@/modules/access/domain/profiles/profiles';

class MeUserResponse {
  id: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  email: string;
  @ApiProperty({ enum: ['none', 'admin', 'support'] }) platformRole: PlatformRole;
  /** A troca do próprio e-mail; nulo para Admin e suporte (Conta RN01). */
  @ApiProperty({ type: () => MeEmailChangeResponse, nullable: true })
  emailChange: MeEmailChangeResponse | null;
  /** A exclusão pedida, nos 7 dias para desistir (Conta RN09); nulo sem pedido. */
  @ApiProperty({ type: () => MeDeletionResponse, nullable: true })
  deletion: MeDeletionResponse | null;
}

class MeSoleOwnerWeddingResponse {
  weddingId: string;
  name: string;
}

class MeDeletionResponse {
  @ApiProperty({ format: 'date-time' }) requestedAt: string;
  /** 00:00 de Brasília do dia em que o acesso sai. */
  @ApiProperty({ format: 'date-time' }) accessEndsAt: string;
  /** Os casamentos em que o outro dono saiu ou pediu para sair: o Cancelar a deixa sozinha. */
  @ApiProperty({ type: [MeSoleOwnerWeddingResponse] })
  soleOwnerAfterCancel: MeSoleOwnerWeddingResponse[];
}

class MeEmailChangeResponse {
  /** Preenchido nos 7 dias depois de uma troca: quando dá para trocar de novo. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) availableAt: string | null;
  /** Preenchido enquanto o Cancelar da última troca vale. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  cancelableUntil: string | null;
}

class MeLifecycleResponse {
  @ApiProperty({
    enum: ['awaiting_couple', 'draft', 'published', 'post_event', 'grace', 'expired'],
  })
  status: string;
  /** Bloqueado pelo suporte (Casamento bloqueado RN07): a faixa substitui as outras. */
  blocked: boolean;
  /** A data de saída do ar (último dia pago). */
  @ApiProperty({ type: String, nullable: true, example: '2027-02-14' }) endDate: string | null;
  /** O último dia no ar na carência; o selo "Vence em N dias" conta até o expiredAt. */
  @ApiProperty({ type: String, nullable: true, example: '2027-02-21' }) graceUntil: string | null;
  @ApiProperty({ type: String, nullable: true, example: '2027-02-22' }) expiredAt: string | null;
  /**
   * Até onde está pago (o paidThrough): com ele depois de hoje, a faixa e o
   * Dashboard do caso B, também para a colaboradora (decisões 293(5) e 296(2)).
   */
  @ApiProperty({ type: String, nullable: true, example: '2027-02-14' }) paidThrough: string | null;
  @ApiProperty({ type: String, nullable: true }) deletionScheduledFor: string | null;
  /** Quem pediu a exclusão: a conta da única pessoa dona ou o casal (Conta RN09). */
  @ApiProperty({ enum: ['account', 'wedding'], nullable: true })
  deletionSource: 'account' | 'wedding' | null;
  /** A lápide da conta espera uma trava: o motivo no lugar da data que já passou (Conta RN11). */
  @ApiProperty({ type: DeletionHoldResponse, nullable: true })
  deletionHold: DeletionHoldResponse | null;
}

class MeMembershipResponse {
  weddingId: string;
  @ApiProperty({ enum: ['owner', 'collaborator'] }) role: 'owner' | 'collaborator';
  /** "Ana & Marcos" (decisão 163). */
  weddingName: string;
  @ApiProperty({ type: String, nullable: true, example: '2027-03-20' }) eventDate: string | null;
  city: string;
  state: string;
  /**
   * O fuso IANA do casamento: as datas com hora e o "hoje" das faixas e da
   * cobrança (decisões 263(2) e 316(6)).
   */
  @ApiProperty({ example: 'America/Sao_Paulo' }) timezone: string;
  /** As faixas e o selo da Topbar (Data de saída do ar RN06; decisão 231). */
  @ApiProperty({ type: MeLifecycleResponse }) lifecycle: MeLifecycleResponse;
}

class MePlannerResponse {
  @ApiProperty({ example: 'Prado Assessoria' }) organization: string;
  weddingsCount: number;
}

class MeReferrerResponse {
  @ApiProperty({ enum: ['planner', 'seller'] }) kind: 'planner' | 'seller';
  referralCode: string;
  /**
   * O saldo guardado (disponível + aguardando + ajustes), em centavos, só no vendedor: a tela de
   * excluir a conta mostra o valor e o caminho do privacidade@ (Conta RN08; 484(7)).
   */
  @ApiProperty({ type: Number, nullable: true }) balanceCents: number | null;
}

/** GET /v1/me (decisões 163, 174 e 177). */
/** Uma forma de entrar da conta (Configurações › Acesso; decisão 254): sem e-mail nem ids. */
class MeIdentityResponse {
  @ApiProperty({ enum: ['google', 'email'] }) provider: 'google' | 'email';
}

/** O Ver como o casal aberto (Backoffice - acesso RN08): a faixa "Você está vendo como…". */
class MeSupportSessionResponse {
  /** Para o Sair encerrar esta sessão (decisão 403(11)). */
  @ApiProperty({ format: 'uuid' }) supportSessionId: string;
  @ApiProperty({ format: 'uuid' }) weddingId: string;
  @ApiProperty({ example: 'Ana & Marcos' }) coupleNames: string;
  /** Os primeiros nomes, como na central: a faixa diz "Ana e Marcos" (decisão 316(12)). */
  @ApiProperty({ type: [String], example: ['Ana', 'Marcos'] }) partnerNames: [string, string];
  /**
   * O ciclo de vida do casal visto, com o bloqueio: as faixas e as travas da
   * área, como no vínculo (decisão 316(12)).
   */
  @ApiProperty({ type: MeLifecycleResponse }) lifecycle: MeLifecycleResponse;
  @ApiProperty({ format: 'date-time' }) startedAt: string;
  /** Sem nova requisição, a sessão acaba aqui (30 minutos sem uso ou o teto de 2 horas). */
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
}

export class MeEventStaffWeddingResponse {
  @ApiProperty({ example: 'Ana & Marcos' }) names: string;
  @ApiProperty({ type: String, format: 'date', nullable: true }) eventDate: string | null;
  /** O fuso do casamento, em que a janela é mostrada (decisão 468). */
  @ApiProperty({ example: 'America/Sao_Paulo' }) timezone: string;
  @ApiProperty({ type: String, nullable: true }) city: string | null;
  @ApiProperty({ type: String, nullable: true }) state: string | null;
}

export class MeEventStaffAccessResponse {
  @ApiProperty({ format: 'uuid' }) weddingId: string;
  /** `suspended` não diz o motivo. */
  @ApiProperty({ enum: ['upcoming', 'open', 'suspended'] })
  state: 'upcoming' | 'open' | 'suspended';
  /** Nulos no casamento sem data. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) windowStart: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) windowEnd: string | null;
  @ApiProperty({ type: MeEventStaffWeddingResponse }) wedding: MeEventStaffWeddingResponse;
}

export class MeResponse {
  user: MeUserResponse;
  @ApiProperty({ type: [MeMembershipResponse] }) memberships: MeMembershipResponse[];
  @ApiProperty({ type: MePlannerResponse, nullable: true }) planner: MePlannerResponse | null;
  @ApiProperty({ enum: PROFILE_KINDS, isArray: true }) profiles: ProfileKind[];
  @ApiProperty({ enum: PROFILE_KINDS, nullable: true }) activeProfile: ProfileKind | null;
  @ApiProperty({ enum: PROFILE_KINDS, nullable: true }) lastProfileOnDevice: ProfileKind | null;
  @ApiProperty({ type: MeReferrerResponse, nullable: true }) referrer: MeReferrerResponse | null;
  authenticatedAt: string;
  /** O cadastro próprio de cerimonialista está aberto (Cadastro e perfil RN02). */
  plannerSignupEnabled: boolean;
  /** As formas de entrar: Google e E-mail com código (Configurações › Acesso; decisão 254). */
  @ApiProperty({ type: [MeIdentityResponse] }) identities: MeIdentityResponse[];
  @ApiProperty({ type: MeSupportSessionResponse, nullable: true })
  supportSession: MeSupportSessionResponse | null;
  /**
   * Os acessos de equipe do evento que ainda não acabaram (Equipe do evento
   * RN05 e RN12), na ordem em que abrem.
   */
  @ApiProperty({ type: [MeEventStaffAccessResponse] })
  eventStaffAccesses: MeEventStaffAccessResponse[];

  static from({ me }: { me: Me }): MeResponse {
    return {
      user: {
        ...me.user,
        deletion: me.deletion && {
          requestedAt: me.deletion.requestedAt.toISOString(),
          accessEndsAt: me.deletion.accessEndsAt.toISOString(),
          soleOwnerAfterCancel: me.deletion.soleOwnerAfterCancel,
        },
        emailChange: me.emailChange && {
          availableAt: me.emailChange.availableAt?.toISOString() ?? null,
          cancelableUntil: me.emailChange.cancelableUntil?.toISOString() ?? null,
        },
      },
      memberships: me.memberships.map((membership) => ({
        ...membership,
        eventDate: membership.eventDate?.toISOString().slice(0, 10) ?? null,
      })),
      planner: me.planner,
      profiles: me.profiles,
      activeProfile: me.activeProfile,
      lastProfileOnDevice: me.lastProfileOnDevice,
      referrer: me.referrer,
      authenticatedAt: me.authenticatedAt.toISOString(),
      plannerSignupEnabled: me.plannerSignupEnabled,
      identities: me.identities,
      eventStaffAccesses: me.eventStaffAccesses.map(({ weddingId, state, window, wedding }) => ({
        weddingId,
        state,
        windowStart: window?.start.toISOString() ?? null,
        windowEnd: window?.end.toISOString() ?? null,
        wedding: { ...wedding, eventDate: wedding.eventDate?.toISOString().slice(0, 10) ?? null },
      })),
      supportSession: me.supportSession
        ? {
            ...me.supportSession,
            startedAt: me.supportSession.startedAt.toISOString(),
            expiresAt: me.supportSession.expiresAt.toISOString(),
          }
        : null,
    };
  }
}

export class SetActiveProfileBody {
  @ApiProperty({ enum: PROFILE_KINDS }) @IsIn(PROFILE_KINDS) profile: ProfileKind;
}

export class SetActiveProfileResponse {
  @ApiProperty({ enum: PROFILE_KINDS }) activeProfile: ProfileKind;
  @ApiProperty({ example: '/app' }) home: string;
}
