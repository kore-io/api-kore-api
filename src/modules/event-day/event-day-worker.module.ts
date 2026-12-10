import { Module } from '@nestjs/common';
import { TrashSourcesModule } from '@/modules/guests/trash-sources.module';
import { PrismaSeatingTableTrashPurge } from './infrastructure/backoffice/prisma-seating-table-trash-purge';

/** Rotinas do Dia do evento, do lado do worker. */
@Module({
  imports: [TrashSourcesModule],
  // O expurgo diário apaga as mesas removidas (Mapa de mesas RN08).
  providers: [PrismaSeatingTableTrashPurge],
})
export class EventDayWorkerModule {}
