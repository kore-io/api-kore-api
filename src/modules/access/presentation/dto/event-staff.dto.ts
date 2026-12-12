import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength } from 'class-validator';
import { NoControlCharacters } from '@/shared/http/no-control-characters.decorator';
import { OptionalNotNull } from '@/shared/http/optional-not-null';
import type { EventStaffInvitationView } from '@/modules/access/application/event-staff/get-event-staff-invitation.use-case';
import type { EventStaffList } from '@/modules/access/application/event-staff/list-event-staff.use-case';
import type { SentEventStaffInvite } from '@/modules/access/application/event-staff/manage-event-staff.use-cases';
import type {
  EventStaffSituation,
  EventWindow,
} from '@/modules/access/domain/event-staff/event-staff';

const SITUATIONS = ['pending', 'expired', 'accepted'] as const;
const dateOnly = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

export class InviteEventStaffBody {
  @ApiProperty({ format: 'email', maxLength: 254 })
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class AcceptEventStaffInvitationBody {
  /** Só quando a conta ainda não tem nome. */
  @ApiPropertyOptional({ maxLength: 120 })
  @OptionalNotNull()
  @NoControlCharacters()
  @IsString()
  @MaxLength(120)
  name?: string;

  /** A versão dos Termos de Uso marcada; só se a pessoa ainda não aceitou a em vigor. */
  @ApiPropertyOptional({ maxLength: 20 })
  @OptionalNotNull()
  @IsString()
  @MaxLength(20)
  termsVersion?: string;

  /** A versão do compromisso de confidencialidade marcada; idem. */
  @ApiPropertyOptional({ maxLength: 20 })
  @OptionalNotNull()
  @IsString()
  @MaxLength(20)
  confidentialityVersion?: string;
}

export class EventWindowResponse {
  @ApiProperty({ format: 'date-time' }) start: string;
  @ApiProperty({ format: 'date-time' }) end: string;

  static from({ window }: { window: EventWindow | null }): EventWindowResponse | null {
    return window ? { start: window.start.toISOString(), end: window.end.toISOString() } : null;
  }
}

export class EventStaffPersonResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  /** Mascarado no Ver como o casal (RN15; decisão 481(2)). */
  @ApiProperty() email: string;
  /** Nulo até o aceite. */
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ enum: SITUATIONS }) status: EventStaffSituation;
  /** O nome de quem convidou. */
  @ApiProperty({ type: String, nullable: true }) invitedBy: string | null;
  /** A conta de quem convidou foi excluída (Conta RN11): o nome vem nulo. */
  @ApiProperty() invitedByAccountDeleted: boolean;
  /**
   * O vínculo ativo de quem convidou, o mesmo `id` de GET .../memberships; nulo
   * quando quem convidou não tem mais vínculo no casamento. Para a frase de
   * queda ao remover a cerimonialista (decisão 480(5)).
   */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  invitedByMembershipId: string | null;
  /** Até quando o convite vale; nulo no aceito, que segue a janela. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expiresAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) acceptedAt: string | null;
}

export class EventStaffListResponse {
  @ApiProperty({ type: [EventStaffPersonResponse] }) data: EventStaffPersonResponse[];
  /** Nula sem a data do casamento. */
  @ApiProperty({ type: EventWindowResponse, nullable: true }) window: EventWindowResponse | null;
  /** Quantos contam no limite: aceitos na janela e convites não vencidos. */
  @ApiProperty({ type: 'integer' }) count: number;
  @ApiProperty({ type: 'integer' }) limit: number;
  /** Os e-mails que quem pede já convidou; vazio no Ver como o casal. */
  @ApiProperty({ type: [String] }) suggestions: string[];

  static from({ list }: { list: EventStaffList }): EventStaffListResponse {
    return {
      data: list.people.map((person) => ({
        id: person.id,
        email: person.email,
        name: person.name,
        status: person.situation,
        invitedBy: person.invitedBy,
        invitedByAccountDeleted: person.invitedByAccountDeleted,
        invitedByMembershipId: person.invitedByMembershipId,
        expiresAt: person.expiresAt?.toISOString() ?? null,
        acceptedAt: person.acceptedAt?.toISOString() ?? null,
      })),
      window: EventWindowResponse.from({ window: list.window }),
      count: list.counted,
      limit: list.limit,
      suggestions: list.suggestions,
    };
  }
}

export class EventStaffInviteResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() email: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;

  static from({ invite }: { invite: SentEventStaffInvite }): EventStaffInviteResponse {
    return { id: invite.id, email: invite.email, expiresAt: invite.expiresAt.toISOString() };
  }
}

export class EventStaffInvitationWeddingResponse {
  @ApiProperty({ example: 'Ana & Marcos' }) names: string;
  @ApiProperty({ type: String, format: 'date', nullable: true }) eventDate: string | null;
  /** O fuso do casamento, em que a janela é mostrada (decisão 468). */
  @ApiProperty({ example: 'America/Sao_Paulo' }) timezone: string;
  @ApiProperty({ type: String, nullable: true }) city: string | null;
  @ApiProperty({ type: String, nullable: true }) state: string | null;
}

export class EventStaffTermsResponse {
  @ApiProperty() termsVersion: string;
  @ApiProperty() termsAccepted: boolean;
  @ApiProperty() confidentialityVersion: string;
  @ApiProperty() confidentialityAccepted: boolean;
}

export class EventStaffInvitationResponse {
  @ApiProperty({ type: EventStaffInvitationWeddingResponse })
  wedding: EventStaffInvitationWeddingResponse;
  /** O primeiro nome de quem convidou. */
  @ApiProperty() invitedBy: string;
  /** A conta de quem convidou foi excluída (Conta RN11): o nome vem vazio. */
  @ApiProperty() invitedByAccountDeleted: boolean;
  @ApiProperty({ type: EventWindowResponse, nullable: true }) window: EventWindowResponse | null;
  @ApiProperty({ type: EventStaffTermsResponse }) terms: EventStaffTermsResponse;
  /** Com sessão de conta sem nome: o aceite pede o nome. */
  @ApiProperty() needsName: boolean;
  /** Com sessão de outro e-mail: o aceite vai recusar. */
  @ApiProperty() sessionEmailMismatch: boolean;

  static from({ view }: { view: EventStaffInvitationView }): EventStaffInvitationResponse {
    return {
      wedding: { ...view.wedding, eventDate: dateOnly(view.wedding.eventDate) },
      invitedBy: view.invitedBy,
      invitedByAccountDeleted: view.invitedByAccountDeleted,
      window: EventWindowResponse.from({ window: view.window }),
      terms: view.terms,
      needsName: view.needsName,
      sessionEmailMismatch: view.sessionEmailMismatch,
    };
  }
}

export class AcceptEventStaffInvitationResponse {
  @ApiProperty({ format: 'uuid' }) weddingId: string;
  @ApiProperty({ type: EventWindowResponse, nullable: true }) window: EventWindowResponse | null;
}
