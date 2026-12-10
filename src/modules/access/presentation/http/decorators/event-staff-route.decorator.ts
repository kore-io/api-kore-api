import { SetMetadata } from '@nestjs/common';
import type { EventStaffAccessMode } from '@/modules/access/application/services/event-day-actor.service';

export const EVENT_STAFF_ROUTE = 'eventStaffRoute';

/**
 * A rota entra na lista fechada da equipe do evento (Equipe do evento RN07;
 * decisão 407): `allowed` ela usa; `forbidden` responde 403 ACTION_NOT_ALLOWED.
 * Sem a marca, a equipe recebe 404, como quem não tem vínculo.
 */
export const EventStaffRoute = (staff: EventStaffAccessMode) =>
  SetMetadata(EVENT_STAFF_ROUTE, staff);
