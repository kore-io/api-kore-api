import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { EventStaffRoute } from '@/modules/access/presentation/http/decorators/event-staff-route.decorator';
import { ReadOnlyRoute } from '@/modules/access/presentation/http/decorators/read-only-route.decorator';
import {
  CheckInGuest,
  CheckInGuests,
  UndoCheckIn,
} from '@/modules/event-day/application/check-in/arrivals.use-cases';
import {
  GetCheckInBoard,
  GetCheckInParty,
  ListCheckInGuests,
  ListCheckInTables,
  LookupCheckInQr,
  SearchCheckIn,
} from '@/modules/event-day/application/check-in/read-check-in.use-cases';
import {
  CheckInPartyNotFoundError,
  SeatingGuestNotFoundError,
} from '@/modules/event-day/domain/event-day.errors';
import {
  CheckInArrivalResponse,
  CheckInArrivalsBody,
  CheckInArrivalsResponse,
  CheckInBoardResponse,
  CheckInListQuery,
  CheckInListResponse,
  CheckInLookupBody,
  CheckInLookupResponse,
  CheckInPartyResponse,
  CheckInSearchQuery,
  CheckInSearchResponse,
  CheckInSourceBody,
  CheckInSourceQuery,
  CheckInTablesResponse,
} from '@/modules/event-day/presentation/dto/check-in.dto';
import {
  CheckInClosedErrorBody,
  CheckInQrInvalidErrorBody,
} from '@/modules/event-day/presentation/dto/event-day-error.dto';
import { toHttpError } from '@/modules/event-day/presentation/errors/event-day-http-errors';
import {
  GuestNotFoundErrorBody,
  PartyNotFoundErrorBody,
} from '@/modules/guests/presentation/dto/guests-error.dto';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { CheckInReadRateLimitGuard } from '@/shared/rate-limit/user-rate-limit.guard';

const uuidParam = (name: string, error: () => Error) =>
  Param(name, new ParseUUIDPipe({ exceptionFactory: () => toHttpError(error()) as Error }));
const GuestId = () => uuidParam('guestId', () => new SeatingGuestNotFoundError());
const PartyId = () => uuidParam('partyId', () => new CheckInPartyNotFoundError());

async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toHttpError(error);
  }
}

const READ_ERRORS = [ActionNotAllowedErrorBody, WeddingNotFoundErrorBody] as const;
const WRITE_ERRORS = [
  ActionNotAllowedErrorBody,
  WeddingNotFoundErrorBody,
  CheckInClosedErrorBody,
] as const;

/** O Check-in (F9), do casal, da cerimonialista e da equipe do evento. */
@ApiTags('event-day')
@Controller('weddings/:weddingId')
export class CheckInController {
  constructor(
    private readonly lookupQr: LookupCheckInQr,
    private readonly searchGuests: SearchCheckIn,
    private readonly getParty: GetCheckInParty,
    private readonly listTables: ListCheckInTables,
    private readonly checkInGuest: CheckInGuest,
    private readonly undoCheckIn: UndoCheckIn,
    private readonly checkInGuests: CheckInGuests,
    private readonly getBoard: GetCheckInBoard,
    private readonly listGuests: ListCheckInGuests,
  ) {}

  /**
   * O estado e o placar (RN10), consultado de tempos em tempos: com o
   * `If-None-Match` da resposta anterior, 304 quando nada mudou. O `ETag` cobre
   * a revisão e o estado, para a janela que abre ou fecha não virar 304.
   */
  @Get('check-in')
  @EventStaffRoute('allowed')
  @Header('Cache-Control', 'private, no-cache')
  // Com o 304 declarado, o 200 deixa de ser inferido.
  @ApiOkResponse({ type: CheckInBoardResponse })
  @ApiResponse({ status: 304, description: 'Nada mudou desde o ETag enviado.' })
  @ApiErrorResponses(...commonErrors({ session: true }), ...READ_ERRORS)
  board(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CheckInBoardResponse> {
    return answer(async () => {
      const board = CheckInBoardResponse.from({
        board: await this.getBoard.execute({ userId: session.userId, weddingId, now: new Date() }),
      });
      // O Express compara com o If-None-Match e responde o 304.
      const digest = createHash('sha256').update(JSON.stringify(board)).digest('base64url');
      response.setHeader('ETag', `W/"${digest}"`);
      return board;
    });
  }

  /** Quem chegou e quem falta, de 50 em 50 (RN10). */
  @Get('check-in/lists')
  @EventStaffRoute('allowed')
  @Header('Cache-Control', 'no-store')
  @ApiErrorResponses(...commonErrors({ validated: true, session: true }), ...READ_ERRORS)
  lists(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Query() query: CheckInListQuery,
  ): Promise<CheckInListResponse> {
    return answer(async () => {
      const { rows, nextCursor } = await this.listGuests.execute({
        userId: session.userId,
        weddingId,
        kind: query.kind,
        cursor: query.cursor,
      });
      return { ...CheckInSearchResponse.from({ rows }), nextCursor };
    });
  }

  /** Resolve o QR do convite; não grava (RN06). 60 por minuto, com a busca. */
  @Post('check-in/lookup')
  @ReadOnlyRoute()
  @EventStaffRoute('allowed')
  @UseGuards(CheckInReadRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true }),
    ...READ_ERRORS,
    CheckInQrInvalidErrorBody,
  )
  lookup(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: CheckInLookupBody,
    @Ip() ip: string,
  ): Promise<CheckInLookupResponse> {
    return answer(async () => {
      const { mode, reason, ...party } = await this.lookupQr.execute({
        userId: session.userId,
        weddingId,
        token: body.token,
        ip,
        now: new Date(),
      });
      return { ...CheckInPartyResponse.from({ party }), mode, reason };
    });
  }

  /** Busca por nome do convidado ou do grupo, até 20 (RN08). */
  @Get('check-in/search')
  @EventStaffRoute('allowed')
  @UseGuards(CheckInReadRateLimitGuard)
  @Header('Cache-Control', 'no-store')
  @ApiErrorResponses(...commonErrors({ validated: true, session: true }), ...READ_ERRORS)
  search(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Query() query: CheckInSearchQuery,
  ): Promise<CheckInSearchResponse> {
    return answer(async () =>
      CheckInSearchResponse.from({
        rows: await this.searchGuests.execute({
          userId: session.userId,
          weddingId,
          term: query.q,
        }),
      }),
    );
  }

  /** O grupo aberto pela busca ou pelas listas. */
  @Get('check-in/parties/:partyId')
  @EventStaffRoute('allowed')
  @Header('Cache-Control', 'no-store')
  @ApiErrorResponses(...commonErrors({ session: true }), ...READ_ERRORS, PartyNotFoundErrorBody)
  party(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @PartyId() partyId: string,
  ): Promise<CheckInPartyResponse> {
    return answer(async () =>
      CheckInPartyResponse.from({
        party: await this.getParty.execute({ userId: session.userId, weddingId, partyId }),
      }),
    );
  }

  /** As mesas para o "Mudar de mesa" (RN11). */
  @Get('check-in/tables')
  @EventStaffRoute('allowed')
  @ApiErrorResponses(...commonErrors({ session: true }), ...READ_ERRORS)
  tables(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
  ): Promise<CheckInTablesResponse> {
    return answer(async () => ({
      data: await this.listTables.execute({ userId: session.userId, weddingId }),
    }));
  }

  /** "Chegou": a primeira hora fica; repetir devolve o que já estava (RN09). */
  @Put('guests/:guestId/check-in')
  @EventStaffRoute('allowed')
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ...WRITE_ERRORS,
    GuestNotFoundErrorBody,
  )
  arrive(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GuestId() guestId: string,
    @Body() body: CheckInSourceBody,
    @Ip() ip: string,
  ): Promise<CheckInArrivalResponse> {
    return answer(async () =>
      CheckInArrivalResponse.from({
        arrival: await this.checkInGuest.execute({
          userId: session.userId,
          weddingId,
          guestId,
          via: body.via ?? null,
          ip: ip ?? null,
          now: new Date(),
        }),
      }),
    );
  }

  /** Desfaz a chegada, também quando não havia (RN09). */
  @Delete('guests/:guestId/check-in')
  @EventStaffRoute('allowed')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ...WRITE_ERRORS,
    GuestNotFoundErrorBody,
  )
  undo(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GuestId() guestId: string,
    @Query() query: CheckInSourceQuery,
    @Ip() ip: string,
  ): Promise<void> {
    return answer(() =>
      this.undoCheckIn.execute({
        userId: session.userId,
        weddingId,
        guestId,
        via: query.via ?? null,
        ip: ip ?? null,
        now: new Date(),
      }),
    );
  }

  /** "Marcar todos os confirmados", até 200 num pedido (RN09). */
  @Post('check-in/arrivals')
  @EventStaffRoute('allowed')
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ...WRITE_ERRORS,
  )
  arrivals(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: CheckInArrivalsBody,
    @Ip() ip: string,
  ): Promise<CheckInArrivalsResponse> {
    return answer(async () =>
      CheckInArrivalsResponse.from({
        result: await this.checkInGuests.execute({
          userId: session.userId,
          weddingId,
          guestIds: body.guestIds,
          via: body.via ?? null,
          ip: ip ?? null,
          now: new Date(),
        }),
      }),
    );
  }
}
