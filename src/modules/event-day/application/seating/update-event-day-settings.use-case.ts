import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  SEATING_STORE,
  type EventDaySettings,
  type SeatingStore,
} from '@/modules/event-day/application/ports/seating-store.port';

/** As chaves "Mostrar a mesa no site" e "Mostrar o QR no site" (RN09). */
@Injectable()
export class UpdateEventDaySettings {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SEATING_STORE) private readonly store: SeatingStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({
    userId,
    weddingId,
    changes,
    ip,
    now,
  }: {
    userId: string;
    weddingId: string;
    changes: Partial<EventDaySettings>;
    ip: string | null;
    now: Date;
  }): Promise<EventDaySettings> {
    await this.authorization.requireEventDay({
      userId,
      weddingId,
      action: 'manage_event_day_settings',
    });
    await this.store.lockWedding({ weddingId });
    const before = await this.store.settings({ weddingId });
    const changed = Object.fromEntries(
      Object.entries(changes).filter(
        ([key, value]) => value !== undefined && before[key as keyof EventDaySettings] !== value,
      ),
    ) as Partial<EventDaySettings>;
    if (Object.keys(changed).length === 0) return before;
    await this.store.updateSettings({ weddingId, changes: changed, now });
    await this.log.record({
      entry: {
        action: 'event_day.settings_updated',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data: changed,
        ...(ip ? { ip } : {}),
      },
    });
    return { ...before, ...changed };
  }
}
