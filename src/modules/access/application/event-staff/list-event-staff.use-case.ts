import { Inject, Injectable } from '@nestjs/common';
import { SupportContext } from '@/shared/database/support-context';
import { maskEmail } from '@/shared/kernel/text/mask-email';
import {
  EVENT_STAFF_STORE,
  type EventStaffStore,
} from '@/modules/access/application/ports/event-staff-store.port';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  countsTowardsLimit,
  EVENT_STAFF_MAX,
  eventStaffSituation,
  eventWindow,
  inviteExpiresAt,
  type EventStaffSituation,
  type EventWindow,
} from '@/modules/access/domain/event-staff/event-staff';

export interface EventStaffList {
  people: {
    id: string;
    email: string;
    name: string | null;
    situation: EventStaffSituation;
    invitedBy: string | null;
    invitedByAccountDeleted: boolean;
    invitedByMembershipId: string | null;
    /** Nulo no aceito: o acesso dele segue a janela. */
    expiresAt: Date | null;
    acceptedAt: Date | null;
  }[];
  window: EventWindow | null;
  counted: number;
  limit: number;
  suggestions: string[];
}

/** A seção Equipe do evento em Colaboradores (RN03, RN11 e RN14). */
@Injectable()
export class ListEventStaff {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(EVENT_STAFF_STORE) private readonly store: EventStaffStore,
    private readonly support: SupportContext,
  ) {}

  async execute({
    userId,
    weddingId,
    now,
  }: {
    userId: string;
    weddingId: string;
    now: Date;
  }): Promise<EventStaffList> {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'manage_event_staff' });
    const window = eventWindow(await this.store.wedding({ weddingId }));
    const rows = await this.store.list({ weddingId });
    const names = await this.store.names({ weddingId });
    const inviters = await this.store.inviterMemberships({ weddingId });
    // O suporte não vê o e-mail de quem é só equipe (RN15; decisões 417(6) e 481(2)).
    const supporting = Boolean(this.support.forWedding(weddingId));
    const people = rows.map((row) => {
      const situation = eventStaffSituation({ ...row, window, now });
      return {
        id: row.id,
        email: supporting ? maskEmail(row.email) : row.email,
        name: names.get(row.id)?.name ?? null,
        situation,
        invitedBy: names.get(row.id)?.invitedBy ?? null,
        invitedByAccountDeleted: names.get(row.id)?.invitedByAccountDeleted ?? false,
        invitedByMembershipId: inviters.get(row.id) ?? null,
        expiresAt: situation === 'accepted' ? null : inviteExpiresAt({ ...row, window }),
        acceptedAt: row.acceptedAt,
      };
    });
    return {
      people,
      window,
      counted: people.filter(({ situation }) => countsTowardsLimit({ situation, window, now }))
        .length,
      limit: EVENT_STAFF_MAX,
      // As sugestões são de quem pede; no Ver como o casal não há quem convide.
      suggestions: supporting ? [] : await this.store.suggestions(),
    };
  }
}
