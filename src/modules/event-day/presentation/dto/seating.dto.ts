import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { OptionalNotNull } from '@/shared/http/optional-not-null';
import { cleanLine } from '@/shared/kernel/text/clean-line';
import type { SeatingMap } from '@/modules/event-day/application/seating/get-seating.use-case';
import type { SeatAssignments } from '@/modules/event-day/application/seating/seat-guests.use-cases';
import type { SeatingTableView } from '@/modules/event-day/application/seating/seating-tables.use-cases';
import type { EventDaySettings } from '@/modules/event-day/application/ports/seating-store.port';
import {
  SEATING_ATTENTION_REASONS,
  SEATING_BATCH_MAX,
  SEATING_SKIP_REASONS,
  SEATING_TABLE_NAME_MAX as NAME_MAX,
  SEATING_TABLE_SEATS_MAX as SEATS_MAX,
  SEATING_TABLE_SEATS_MIN as SEATS_MIN,
  type SeatingAttentionReason,
  type SeatingSkipReason,
} from '@/modules/event-day/domain/seating';

const line = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? cleanLine({ value }) : value;

const RSVP = ['pending', 'confirmed', 'declined'] as const;
const AGE_GROUPS = ['adult', 'child', 'baby'] as const;

export class CreateSeatingTableBody {
  /** Aparece aos convidados no site, quando a mesa está visível. */
  @ApiProperty({ maxLength: NAME_MAX, example: 'Mesa 4' })
  @Transform(line)
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name: string;

  @ApiProperty({ type: 'integer', minimum: SEATS_MIN, maximum: SEATS_MAX })
  @IsInt()
  @Min(SEATS_MIN)
  @Max(SEATS_MAX)
  seats: number;
}

export class UpdateSeatingTableBody {
  @ApiPropertyOptional({ maxLength: NAME_MAX })
  @Transform(line)
  @OptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: SEATS_MIN, maximum: SEATS_MAX })
  @OptionalNotNull()
  @IsInt()
  @Min(SEATS_MIN)
  @Max(SEATS_MAX)
  seats?: number;

  /** A versão que a tela leu. */
  @ApiProperty({ type: 'integer', minimum: 1 })
  @IsInt()
  @Min(1)
  version: number;
}

export class SeatGuestBody {
  /** A mesa; nula, tira da mesa. */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  tableId: string | null;
}

export class AssignSeatsBody extends SeatGuestBody {
  @ApiProperty({ type: [String], maxItems: SEATING_BATCH_MAX })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(SEATING_BATCH_MAX)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  guestIds: string[];
}

export class UpdateEventDaySettingsBody {
  @ApiPropertyOptional()
  @OptionalNotNull()
  @IsBoolean()
  showTableOnSite?: boolean;

  @ApiPropertyOptional()
  @OptionalNotNull()
  @IsBoolean()
  showQrOnSite?: boolean;
}

export class EventDaySettingsResponse {
  @ApiProperty() showTableOnSite: boolean;
  @ApiProperty() showQrOnSite: boolean;

  static from({ settings }: { settings: EventDaySettings }): EventDaySettingsResponse {
    return { showTableOnSite: settings.showTableOnSite, showQrOnSite: settings.showQrOnSite };
  }
}

export class SeatingTableResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: 'integer' }) seats: number;
  /** Confirmados e pendentes sentados, sem os bebês (RN06). Pode passar de `seats`. */
  @ApiProperty({ type: 'integer' }) occupied: number;
  @ApiProperty({ type: 'integer' }) version: number;

  static from({ table }: { table: SeatingTableView }): SeatingTableResponse {
    const { id, name, seats, occupied, version } = table;
    return { id, name, seats, occupied, version };
  }
}

export class SeatingGuestResponse {
  @ApiProperty({ format: 'uuid' }) guestId: string;
  @ApiProperty({ format: 'uuid' }) partyId: string;
  @ApiProperty() partyName: string;
  /** Nulo na vaga de acompanhante sem nome. */
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ enum: RSVP }) rsvpStatus: (typeof RSVP)[number];
  @ApiProperty() isPlusOne: boolean;
  @ApiProperty({ type: String, enum: AGE_GROUPS, nullable: true })
  ageGroup: (typeof AGE_GROUPS)[number] | null;
  /** Nulo: sem mesa. */
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) tableId: string | null;
}

export class SeatingAttentionResponse {
  @ApiProperty({ format: 'uuid' }) guestId: string;
  @ApiProperty({ format: 'uuid' }) partyId: string;
  @ApiProperty() partyName: string;
  /** O recusado e quem está na lixeira não vêm em `guests`: o nome vem aqui. */
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty() isPlusOne: boolean;
  @ApiProperty({ enum: SEATING_ATTENTION_REASONS }) reason: SeatingAttentionReason;
  @ApiProperty({ format: 'uuid' }) tableId: string;
}

export class SeatingTotalsResponse {
  @ApiProperty({ type: 'integer' }) seated: number;
  @ApiProperty({ type: 'integer' }) unseated: number;
  @ApiProperty({ type: 'integer' }) freeSeats: number;
}

export class SeatingResponse {
  /** Em ordem natural do nome. */
  @ApiProperty({ type: [SeatingTableResponse] }) tables: SeatingTableResponse[];
  /** Quem pode ser sentado (confirmados e pendentes, com as vagas), por grupo. */
  @ApiProperty({ type: [SeatingGuestResponse] }) guests: SeatingGuestResponse[];
  /** "Precisa de atenção": sentados que recusaram, foram à lixeira ou voltaram dela. */
  @ApiProperty({ type: [SeatingAttentionResponse] }) attention: SeatingAttentionResponse[];
  @ApiProperty({ type: SeatingTotalsResponse }) totals: SeatingTotalsResponse;
  @ApiProperty({ type: EventDaySettingsResponse }) settings: EventDaySettingsResponse;

  static from({ map }: { map: SeatingMap }): SeatingResponse {
    return {
      tables: map.tables.map((table) => SeatingTableResponse.from({ table })),
      guests: map.guests.map((guest) => ({
        guestId: guest.id,
        partyId: guest.partyId,
        partyName: guest.partyName,
        name: guest.name,
        rsvpStatus: guest.rsvpStatus,
        isPlusOne: guest.isPlusOne,
        ageGroup: guest.ageGroup,
        tableId: guest.tableId,
      })),
      attention: map.attention.map((guest) => ({
        guestId: guest.id,
        partyId: guest.partyId,
        partyName: guest.partyName,
        name: guest.name,
        isPlusOne: guest.isPlusOne,
        reason: guest.reason,
        // Só quem está numa mesa entra na lista.
        tableId: guest.tableId as string,
      })),
      totals: map.totals,
      settings: EventDaySettingsResponse.from({ settings: map.settings }),
    };
  }
}

export class SeatResponse {
  @ApiProperty({ format: 'uuid' }) guestId: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) tableId: string | null;
}

export class SkippedSeatResponse {
  @ApiProperty({ format: 'uuid' }) guestId: string;
  @ApiProperty({ enum: SEATING_SKIP_REASONS }) reason: SeatingSkipReason;
}

export class AssignSeatsResponse {
  /** Quem ficou como o pedido (sentado na mesa ou, com a mesa nula, tirado). */
  @ApiProperty({ type: [String] }) seated: string[];
  @ApiProperty({ type: [SkippedSeatResponse] }) skipped: SkippedSeatResponse[];

  static from({ result }: { result: SeatAssignments }): AssignSeatsResponse {
    return { seated: result.seated, skipped: result.skipped };
  }
}
