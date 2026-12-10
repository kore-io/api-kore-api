import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { EventStaffRoute } from '@/modules/access/presentation/http/decorators/event-staff-route.decorator';
import { GetSeating } from '@/modules/event-day/application/seating/get-seating.use-case';
import {
  AcknowledgeSeatNotice,
  AssignSeats,
  SeatGuest,
} from '@/modules/event-day/application/seating/seat-guests.use-cases';
import {
  CreateSeatingTable,
  RemoveSeatingTable,
  UpdateSeatingTable,
} from '@/modules/event-day/application/seating/seating-tables.use-cases';
import { UpdateEventDaySettings } from '@/modules/event-day/application/seating/update-event-day-settings.use-case';
import {
  SeatingGuestNotFoundError,
  SeatingTableNotFoundError,
} from '@/modules/event-day/domain/event-day.errors';
import {
  GuestDeclinedErrorBody,
  SeatingTableNotFoundErrorBody,
  SeatingTableVersionConflictErrorBody,
  TableLimitReachedErrorBody,
  TableNameTakenErrorBody,
} from '@/modules/event-day/presentation/dto/event-day-error.dto';
import {
  AssignSeatsBody,
  AssignSeatsResponse,
  CreateSeatingTableBody,
  EventDaySettingsResponse,
  SeatGuestBody,
  SeatingResponse,
  SeatingTableResponse,
  SeatResponse,
  UpdateEventDaySettingsBody,
  UpdateSeatingTableBody,
} from '@/modules/event-day/presentation/dto/seating.dto';
import { toHttpError } from '@/modules/event-day/presentation/errors/event-day-http-errors';
import { GuestNotFoundErrorBody } from '@/modules/guests/presentation/dto/guests-error.dto';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';

const uuidParam = (name: string, error: () => Error) =>
  Param(name, new ParseUUIDPipe({ exceptionFactory: () => toHttpError(error()) as Error }));
const TableId = () => uuidParam('tableId', () => new SeatingTableNotFoundError());
const GuestId = () => uuidParam('guestId', () => new SeatingGuestNotFoundError());

async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toHttpError(error);
  }
}

/** O Mapa de mesas (F9; Mapa de mesas), do casal e da cerimonialista. */
@ApiTags('event-day')
@Controller('weddings/:weddingId')
export class SeatingController {
  constructor(
    private readonly getSeating: GetSeating,
    private readonly createTable: CreateSeatingTable,
    private readonly updateTable: UpdateSeatingTable,
    private readonly removeTable: RemoveSeatingTable,
    private readonly seatGuest: SeatGuest,
    private readonly assignSeats: AssignSeats,
    private readonly acknowledgeNotice: AcknowledgeSeatNotice,
    private readonly updateSettings: UpdateEventDaySettings,
  ) {}

  /** O mapa inteiro, sem paginação (RN03 a RN07 e RN09). */
  @Get('seating')
  @ApiErrorResponses(
    ...commonErrors({ session: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
  )
  get(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
  ): Promise<SeatingResponse> {
    return answer(async () =>
      SeatingResponse.from({
        map: await this.getSeating.execute({ userId: session.userId, weddingId }),
      }),
    );
  }

  /** Nova mesa (RN03). */
  @Post('seating-tables')
  @EventStaffRoute('forbidden')
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    TableNameTakenErrorBody,
    TableLimitReachedErrorBody,
  )
  create(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: CreateSeatingTableBody,
    @Ip() ip: string,
  ): Promise<SeatingTableResponse> {
    return answer(async () =>
      SeatingTableResponse.from({
        table: await this.createTable.execute({
          userId: session.userId,
          weddingId,
          name: body.name,
          seats: body.seats,
          ip: ip ?? null,
          now: new Date(),
        }),
      }),
    );
  }

  /** Editar o nome e os lugares, com a versão (RN03 e RN06). */
  @Patch('seating-tables/:tableId')
  @EventStaffRoute('forbidden')
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    SeatingTableNotFoundErrorBody,
    TableNameTakenErrorBody,
    SeatingTableVersionConflictErrorBody,
  )
  update(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @TableId() tableId: string,
    @Body() body: UpdateSeatingTableBody,
    @Ip() ip: string,
  ): Promise<SeatingTableResponse> {
    return answer(async () =>
      SeatingTableResponse.from({
        table: await this.updateTable.execute({
          userId: session.userId,
          weddingId,
          tableId,
          changes: { name: body.name, seats: body.seats },
          version: body.version,
          ip: ip ?? null,
          now: new Date(),
        }),
      }),
    );
  }

  /** Remover: quem estava nela volta para "sem mesa" (RN08). */
  @Delete('seating-tables/:tableId')
  @EventStaffRoute('forbidden')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    SeatingTableNotFoundErrorBody,
  )
  remove(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @TableId() tableId: string,
    @Ip() ip: string,
  ): Promise<void> {
    return answer(() =>
      this.removeTable.execute({
        userId: session.userId,
        weddingId,
        tableId,
        ip: ip ?? null,
        now: new Date(),
      }),
    );
  }

  /** Sentar, mudar de mesa ou, com a mesa nula, tirar; a última vale (RN04 e RN05). */
  @Put('guests/:guestId/seat')
  @EventStaffRoute('allowed')
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    SeatingTableNotFoundErrorBody,
    GuestNotFoundErrorBody,
    GuestDeclinedErrorBody,
  )
  seat(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GuestId() guestId: string,
    @Body() body: SeatGuestBody,
    @Ip() ip: string,
  ): Promise<SeatResponse> {
    return answer(async () => {
      await this.seatGuest.execute({
        userId: session.userId,
        weddingId,
        guestId,
        tableId: body.tableId,
        ip: ip ?? null,
        now: new Date(),
      });
      return { guestId, tableId: body.tableId };
    });
  }

  /** "Sentar na mesa…", até 200 pessoas; quem não pode volta em `skipped` (RN04 e RN05). */
  @Post('seating/assignments')
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    SeatingTableNotFoundErrorBody,
  )
  assign(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: AssignSeatsBody,
    @Ip() ip: string,
  ): Promise<AssignSeatsResponse> {
    return answer(async () =>
      AssignSeatsResponse.from({
        result: await this.assignSeats.execute({
          userId: session.userId,
          weddingId,
          guestIds: body.guestIds,
          tableId: body.tableId,
          ip: ip ?? null,
          now: new Date(),
        }),
      }),
    );
  }

  /** O "Ok" de quem voltou da lixeira (RN07). */
  @Post('guests/:guestId/seat/acknowledge')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    GuestNotFoundErrorBody,
  )
  acknowledge(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GuestId() guestId: string,
  ): Promise<void> {
    return answer(() =>
      this.acknowledgeNotice.execute({
        userId: session.userId,
        weddingId,
        guestId,
        now: new Date(),
      }),
    );
  }

  /** As chaves "Mostrar a mesa no site" e "Mostrar o QR no site" (RN09). */
  @Patch('event-day-settings')
  @EventStaffRoute('forbidden')
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
  )
  settings(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: UpdateEventDaySettingsBody,
    @Ip() ip: string,
  ): Promise<EventDaySettingsResponse> {
    return answer(async () =>
      EventDaySettingsResponse.from({
        settings: await this.updateSettings.execute({
          userId: session.userId,
          weddingId,
          changes: { showTableOnSite: body.showTableOnSite, showQrOnSite: body.showQrOnSite },
          ip: ip ?? null,
          now: new Date(),
        }),
      }),
    );
  }
}
