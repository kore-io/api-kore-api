import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import type {
  Arrival,
  BatchArrivals,
} from '@/modules/event-day/application/check-in/arrivals.use-cases';
import type { CheckInParty } from '@/modules/event-day/application/check-in/read-check-in.use-cases';
import type { CheckInSearchRow } from '@/modules/event-day/application/ports/check-in-store.port';
import {
  CHECK_IN_BATCH_MAX,
  CHECK_IN_MODES,
  CHECK_IN_REASONS,
  CHECK_IN_SEARCH_MIN,
  CHECK_IN_SKIP_REASONS,
  CHECK_IN_SOURCES,
  type CheckInMode,
  type CheckInReason,
  type CheckInSkipReason,
  type CheckInSource,
} from '@/modules/event-day/domain/check-in';
import { OptionalNotNull } from '@/shared/http/optional-not-null';

const RSVP = ['pending', 'confirmed', 'declined'] as const;
type Rsvp = (typeof RSVP)[number];

export class CheckInLookupBody {
  /** O token do QR do convite, no corpo para não ir a log (RN06). */
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  token: string;
}

export class CheckInSearchQuery {
  @ApiProperty({ minLength: CHECK_IN_SEARCH_MIN, maxLength: 100 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(CHECK_IN_SEARCH_MIN)
  @MaxLength(100)
  q: string;
}

export class CheckInSourceBody {
  /** Por onde a pessoa foi achada, para o log (RN15). */
  @ApiPropertyOptional({ enum: CHECK_IN_SOURCES })
  @OptionalNotNull()
  @IsIn(CHECK_IN_SOURCES)
  via?: CheckInSource;
}

export class CheckInSourceQuery extends CheckInSourceBody {}

export class CheckInArrivalsBody extends CheckInSourceBody {
  @ApiProperty({ type: [String], format: 'uuid', maxItems: CHECK_IN_BATCH_MAX })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CHECK_IN_BATCH_MAX)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  guestIds: string[];
}

export class CheckInByResponse {
  /** Nulo quando a conta de quem marcou foi excluída (RN17). */
  @ApiProperty({ type: String, nullable: true }) name: string | null;
}

export class CheckInTableRefResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
}

export class CheckInGuestResponse {
  @ApiProperty({ format: 'uuid' }) guestId: string;
  /** Nulo na vaga de acompanhante sem nome. */
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty() isPlusOne: boolean;
  @ApiProperty({ enum: RSVP }) rsvpStatus: Rsvp;
  @ApiProperty({ type: CheckInTableRefResponse, nullable: true })
  table: CheckInTableRefResponse | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) checkedInAt: string | null;
  @ApiProperty({ type: CheckInByResponse, nullable: true }) checkedInBy: CheckInByResponse | null;
}

export class CheckInPartyResponse {
  @ApiProperty({ format: 'uuid' }) partyId: string;
  @ApiProperty() partyName: string;
  @ApiProperty({ type: [CheckInGuestResponse] }) guests: CheckInGuestResponse[];

  static from({ party }: { party: CheckInParty }): CheckInPartyResponse {
    return {
      partyId: party.partyId,
      partyName: party.partyName,
      guests: party.guests.map(({ id, checkedInAt, ...guest }) => ({
        guestId: id,
        ...guest,
        checkedInAt: checkedInAt?.toISOString() ?? null,
      })),
    };
  }
}

export class CheckInLookupResponse extends CheckInPartyResponse {
  /** `test` e `read_only` não gravam. */
  @ApiProperty({ enum: CHECK_IN_MODES }) mode: CheckInMode;
  @ApiProperty({ enum: CHECK_IN_REASONS, nullable: true }) reason: CheckInReason | null;
}

export class CheckInSearchResultResponse {
  @ApiProperty({ format: 'uuid' }) guestId: string;
  @ApiProperty({ format: 'uuid' }) partyId: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty() partyName: string;
  @ApiProperty({ enum: RSVP }) rsvpStatus: Rsvp;
  @ApiProperty({ type: String, nullable: true }) tableName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) checkedInAt: string | null;
}

export class CheckInSearchResponse {
  @ApiProperty({ type: [CheckInSearchResultResponse] }) data: CheckInSearchResultResponse[];

  static from({ rows }: { rows: CheckInSearchRow[] }): CheckInSearchResponse {
    return {
      data: rows.map((row) => ({ ...row, checkedInAt: row.checkedInAt?.toISOString() ?? null })),
    };
  }
}

export class CheckInTableResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: 'integer' }) seats: number;
  @ApiProperty({ type: 'integer' }) occupied: number;
}

export class CheckInTablesResponse {
  @ApiProperty({ type: [CheckInTableResponse] }) data: CheckInTableResponse[];
}

export class CheckInArrivalResponse {
  @ApiProperty({ format: 'uuid' }) guestId: string;
  @ApiProperty({ format: 'date-time' }) checkedInAt: string;
  @ApiProperty({ type: CheckInByResponse }) checkedInBy: CheckInByResponse;

  static from({ arrival }: { arrival: Arrival }): CheckInArrivalResponse {
    return { ...arrival, checkedInAt: arrival.checkedInAt.toISOString() };
  }
}

export class CheckInSkippedResponse {
  @ApiProperty({ format: 'uuid' }) guestId: string;
  @ApiProperty({ enum: CHECK_IN_SKIP_REASONS }) reason: CheckInSkipReason;
}

export class CheckInArrivalsResponse {
  @ApiProperty({ type: [String], format: 'uuid' }) marked: string[];
  @ApiProperty({ type: [CheckInSkippedResponse] }) skipped: CheckInSkippedResponse[];

  static from({ result }: { result: BatchArrivals }): CheckInArrivalsResponse {
    return result;
  }
}
