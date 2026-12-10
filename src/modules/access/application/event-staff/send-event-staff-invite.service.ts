import { Inject, Injectable } from '@nestjs/common';
import { AFTER_COMMIT, type AfterCommit } from '@/shared/database/after-commit.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import { zonedInstant } from '@/shared/kernel/time/zoned-instant';
import {
  EVENT_STAFF_MAILER,
  type EventStaffMailer,
} from '@/modules/access/application/ports/event-staff-mailer.port';
import {
  EVENT_STAFF_STORE,
  type EventStaffRow,
  type EventStaffStore,
  type EventStaffWedding,
} from '@/modules/access/application/ports/event-staff-store.port';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  EventStaffInviteRateLimitedError,
  EventStaffLimitReachedError,
  EventStaffWindowEndedError,
} from '@/modules/access/domain/event-staff/event-staff.errors';
import {
  countsTowardsLimit,
  EVENT_STAFF_INVITES_PER_DAY,
  EVENT_STAFF_MAX,
  eventStaffSituation,
  eventWindow,
  windowEnded,
  type EventWindow,
} from '@/modules/access/domain/event-staff/event-staff';
import { firstName } from '@/modules/access/domain/invitations/access-invitation';

export interface InviteContext {
  wedding: EventStaffWedding;
  window: EventWindow | null;
  rows: EventStaffRow[];
}

/** O que o convite e o reenvio têm em comum: as travas, os limites e o e-mail. */
@Injectable()
export class EventStaffInvites {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(EVENT_STAFF_STORE) private readonly store: EventStaffStore,
    @Inject(EVENT_STAFF_MAILER) private readonly mailer: EventStaffMailer,
    @Inject(AFTER_COMMIT) private readonly afterCommit: AfterCommit,
  ) {}

  /** Confere quem pede e a janela, com o casamento e quem convida travados. */
  async begin({
    userId,
    weddingId,
    now,
  }: {
    userId: string;
    weddingId: string;
    now: Date;
  }): Promise<InviteContext> {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'manage_event_staff' });
    await this.store.lockWedding({ weddingId });
    await this.store.lockSender({ userId });
    const wedding = await this.store.wedding({ weddingId });
    const window = eventWindow(wedding);
    if (windowEnded({ window, now })) throw new EventStaffWindowEndedError();
    return { wedding, window, rows: await this.store.list({ weddingId }) };
  }

  /** Mais uma pessoa cabe nos 10 (RN03). */
  requireRoom({ rows, window, now }: InviteContext & { now: Date }): void {
    const counted = rows.filter((row) =>
      countsTowardsLimit({ situation: eventStaffSituation({ ...row, window, now }), window, now }),
    );
    if (counted.length >= EVENT_STAFF_MAX) throw new EventStaffLimitReachedError();
  }

  /** Os 20 do dia de Brasília, somando os casamentos de quem convida (417(4)). */
  async requireDailyQuota({ userId, now }: { userId: string; now: Date }): Promise<void> {
    const since = zonedInstant({
      date: localDate({ at: now, timezone: null }),
      hour: 0,
      timezone: null,
    });
    if ((await this.store.sendsSince({ userId, since })) >= EVENT_STAFF_INVITES_PER_DAY)
      throw new EventStaffInviteRateLimitedError();
  }

  /** Conta o envio e agenda o e-mail para depois do commit. */
  async send({
    userId,
    weddingId,
    wedding,
    to,
    token,
    resent,
    now,
  }: {
    userId: string;
    weddingId: string;
    wedding: EventStaffWedding;
    to: string;
    token: string;
    resent: boolean;
    now: Date;
  }): Promise<void> {
    await this.store.recordSend({ id: uuidV7({ now: now.getTime() }), weddingId, userId, now });
    const partner = wedding.partners.find((one) => one.userId === userId);
    const inviterName = firstName({
      name: partner?.displayName ?? (await this.store.accountName({ userId })) ?? '',
    });
    const name = (slot: number) =>
      firstName({ name: wedding.partners.find((one) => one.slot === slot)?.displayName ?? '' });
    const email = {
      to,
      token,
      resent,
      inviterName,
      partnerNames: [name(1), name(2)] as [string, string],
    };
    this.afterCommit.schedule(() => this.mailer.send({ email }));
  }
}
