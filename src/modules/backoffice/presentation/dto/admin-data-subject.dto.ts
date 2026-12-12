import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { OptionalNotNull } from '@/shared/http/optional-not-null';
import {
  DATA_SUBJECT_STATES,
  type DataSubjectState,
} from '@/modules/backoffice/domain/data-subject-request';
import type { DataSubjectRequestRow } from '@/modules/backoffice/application/ports/data-subject-requests.reader.port';
import { accessEndsAt } from '@/modules/access/domain/account/account-deletion';
import type { OrganizationAdminView } from '@/modules/backoffice/application/ports/organization-admin.store.port';

export class DataSubjectRequestsQuery {
  /** Só os pedidos neste estado; sem ele, todos (o cancelado nunca entra). */
  @ApiProperty({ enum: DATA_SUBJECT_STATES, required: false })
  @IsOptional()
  @IsIn(DATA_SUBJECT_STATES)
  state?: DataSubjectState;

  @ApiProperty({ required: false, description: 'O `nextCursor` da página anterior.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

export class DataSubjectHoldResponse {
  @ApiProperty({
    enum: [
      'refund_window',
      'refund_in_progress',
      'dispute',
      'wedding_blocked',
      'payout_processing',
    ],
  })
  kind: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) until: string | null;
}

export class DataSubjectRequestResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) userId: string;
  /** Nulo depois da lápide. */
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, nullable: true }) email: string | null;
  @ApiProperty({ enum: ['self', 'admin'] }) origin: 'self' | 'admin';
  @ApiProperty({ format: 'date-time' }) requestedAt: string;
  /** O dia em que o pedido chegou, quando o Admin o informou (AAAA-MM-DD). */
  @ApiProperty({ type: String, nullable: true, example: '2027-03-08' }) receivedAt: string | null;
  /** O fim do prazo de resposta de 15 dias, contado de `receivedAt` ou do dia do pedido. */
  @ApiProperty({ type: String, nullable: true, example: '2027-03-23' }) respondBy: string | null;
  /** Quando o e-mail "pedido recebido" foi aceito pelo servidor de envio; nulo = sem resposta. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) answeredAt: string | null;
  @ApiProperty({ enum: DATA_SUBJECT_STATES }) state: DataSubjectState;
  /** 00:00 de Brasília do dia em que o acesso sai. */
  @ApiProperty({ format: 'date-time' }) accessEndsAt: string;
  @ApiProperty({ type: [DataSubjectHoldResponse] }) holds: DataSubjectHoldResponse[];

  static from({ row }: { row: DataSubjectRequestRow }): DataSubjectRequestResponse {
    return {
      id: row.id,
      userId: row.userId,
      name: row.name,
      email: row.email,
      origin: row.origin,
      requestedAt: row.requestedAt.toISOString(),
      receivedAt: row.receivedAt,
      respondBy: row.respondBy,
      answeredAt: row.answeredAt?.toISOString() ?? null,
      state: row.state,
      accessEndsAt: accessEndsAt({ endsOn: row.accessEndsOn }).toISOString(),
      holds: row.holds.map((hold) => ({
        kind: hold.kind,
        until: hold.until?.toISOString() ?? null,
      })),
    };
  }
}

export class DataSubjectRequestsResponse {
  @ApiProperty({ type: [DataSubjectRequestResponse] }) items: DataSubjectRequestResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

class DeletionChecksBody {
  /** A data e a cidade do casamento conferidas com quem pediu. */
  @ApiProperty() @IsBoolean() eventDateAndCity: boolean;
  /** O nome da outra pessoa do casal. */
  @ApiProperty() @IsBoolean() partnerName: boolean;
}

/**
 * Abrir o pedido de exclusão de quem escreveu pelo `privacidade@` (Conta RN18). O motivo registra
 * o canal e o e-mail de origem; as conferências que existirem para a conta, no servidor.
 */
export class AdminUserDeletionBody {
  @ApiProperty({
    minLength: 10,
    maxLength: 500,
    example: 'Pedido por privacidade@kore.com.br, vindo de ana.antiga@gmail.com.',
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;

  /** Dona de casamento: o casamento conferido (um dos dela). */
  @ApiProperty({ required: false, format: 'uuid' })
  @OptionalNotNull()
  @IsUUID()
  weddingId?: string;

  @ApiProperty({ required: false, type: DeletionChecksBody })
  @OptionalNotNull()
  @IsObject()
  @ValidateNested()
  @Type(() => DeletionChecksBody)
  checks?: DeletionChecksBody;

  /** Com pagamento no casamento: os 4 últimos dígitos do documento de quem pagou. */
  @ApiProperty({ required: false, example: '4725' })
  @OptionalNotNull()
  @Matches(/^\d{4}$/)
  payerLast4?: string;

  /** Indicadora com documento cadastrado: o CPF ou CNPJ que a pessoa informou. */
  @ApiProperty({ required: false, example: '529.982.247-25' })
  @OptionalNotNull()
  @IsString()
  @MaxLength(20)
  taxId?: string;

  /** O dia em que o pedido chegou (AAAA-MM-DD, não futuro); o prazo de 15 dias sai dele. */
  @ApiProperty({ required: false, example: '2027-03-08' })
  @OptionalNotNull()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  receivedAt?: string;
}

export class AdminUserDeletionResponse {
  @ApiProperty({ format: 'uuid' }) requestId: string;
  /** 00:00 de Brasília do dia em que o acesso sai. */
  @ApiProperty({ format: 'date-time' }) accessEndsAt: string;
}

class OrganizationMemberResponse {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, nullable: true }) email: string | null;
  @ApiProperty({ enum: ['owner', 'member', 'event_staff'] })
  role: 'owner' | 'member' | 'event_staff';
}

/** A assessoria e os membros ativos, para o Admin indicar a dona (484(15)(B)). */
export class AdminOrganizationResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  name: string;
  hasOwner: boolean;
  @ApiProperty({ type: [OrganizationMemberResponse] }) members: OrganizationMemberResponse[];

  static from({ view }: { view: OrganizationAdminView }): AdminOrganizationResponse {
    return view;
  }
}

export class AdminOrganizationOwnerBody {
  /** O membro ativo que passa a ser dona. */
  @ApiProperty({ format: 'uuid' }) @IsUUID() userId: string;

  @ApiProperty({ minLength: 10, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;
}

export class AdminOrganizationOwnerResponse {
  @ApiProperty({ enum: ['assigned'] }) status: 'assigned';
}
