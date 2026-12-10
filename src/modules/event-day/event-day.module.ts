import { Module } from '@nestjs/common';
import { AccessModule } from '@/modules/access/access.module';
import { SEATING_STORE } from './application/ports/seating-store.port';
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

/** Contexto Dia do evento (F9): o mapa de mesas. */
@Module({
  imports: [AccessModule],
  controllers: [SeatingController],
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
  ],
})
export class EventDayModule {}
