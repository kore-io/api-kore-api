import { Module } from '@nestjs/common';
import { AccessModule } from '@/modules/access/access.module';
import { ipFailureLimitProviders } from '@/shared/rate-limit/ip-failure-limit';
import { CheckInReadRateLimitGuard } from '@/shared/rate-limit/user-rate-limit.guard';
import { CHECK_IN_STORE } from './application/ports/check-in-store.port';
import { SEATING_STORE } from './application/ports/seating-store.port';
import {
  ArrivalWrites,
  CheckInGuest,
  CheckInGuests,
  UndoCheckIn,
} from './application/check-in/arrivals.use-cases';
import {
  CheckInParties,
  GetCheckInBoard,
  GetCheckInParty,
  ListCheckInGuests,
  ListCheckInTables,
  LookupCheckInQr,
  SearchCheckIn,
} from './application/check-in/read-check-in.use-cases';
import { PrismaCheckInStore } from './infrastructure/persistence/prisma-check-in.store';
import { CheckInController } from './presentation/controllers/check-in.controller';
import { GetSeating } from './application/seating/get-seating.use-case';
import {
  AcknowledgeSeatNotice,
  AssignSeats,
  SeatGuest,
  SeatingWrites,
} from './application/seating/seat-guests.use-cases';
import {
  CreateSeatingTable,
  RemoveSeatingTable,
  UpdateSeatingTable,
} from './application/seating/seating-tables.use-cases';
import { UpdateEventDaySettings } from './application/seating/update-event-day-settings.use-case';
import { PrismaSeatingStore } from './infrastructure/persistence/prisma-seating.store';
import { SeatingController } from './presentation/controllers/seating.controller';

/** Contexto Dia do evento (F9): o mapa de mesas e o Check-in. */
@Module({
  imports: [AccessModule],
  controllers: [SeatingController, CheckInController],
  providers: [
    { provide: SEATING_STORE, useClass: PrismaSeatingStore },
    GetSeating,
    CreateSeatingTable,
    UpdateSeatingTable,
    RemoveSeatingTable,
    SeatingWrites,
    SeatGuest,
    AssignSeats,
    AcknowledgeSeatNotice,
    UpdateEventDaySettings,
    { provide: CHECK_IN_STORE, useClass: PrismaCheckInStore },
    ...ipFailureLimitProviders,
    CheckInParties,
    LookupCheckInQr,
    GetCheckInParty,
    SearchCheckIn,
    ListCheckInTables,
    GetCheckInBoard,
    ListCheckInGuests,
    ArrivalWrites,
    CheckInGuest,
    UndoCheckIn,
    CheckInGuests,
    CheckInReadRateLimitGuard,
  ],
})
export class EventDayModule {}
