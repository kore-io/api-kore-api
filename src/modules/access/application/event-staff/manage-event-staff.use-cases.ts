import { Inject, Injectable } from '@nestjs/common';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  EVENT_STAFF_STORE,
  type EventStaffStore,
} from '@/modules/access/application/ports/event-staff-store.port';
import {
  INVITATION_TOKENS,
  type InvitationTokens,
} from '@/modules/access/application/ports/invitation-tokens.port';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { AlreadyMemberError } from '@/modules/access/domain/access.errors';
import {
  EventStaffAlreadyInvitedError,
  EventStaffNotFoundError,
} from '@/modules/access/domain/event-staff/event-staff.errors';
import {
  eventStaffSituation,
  inviteDeadline,
  inviteExpiresAt,
} from '@/modules/access/domain/event-staff/event-staff';
import { EventStaffInvites } from './send-event-staff-invite.service';

interface Actor {
  userId: string;
  weddingId: string;
  ip: string | null;
  now: Date;
}

export interface SentEventStaffInvite {
  id: string;
  email: string;
  expiresAt: Date;
}

/** O log da equipe vai por id, sem e-mail (RN13). */
const entry = ({ userId, weddingId, ip }: Actor, action: string, id: string) => ({
  action,
  actorKind: 'user' as const,
  actorUserId: userId,
  weddingId,
  entityType: 'event_staff_access',
  entityId: id,
  ...(ip ? { ip } : {}),
});

/** Convidar pelo e-mail (RN03 e RN04). */
@Injectable()
export class InviteEventStaff {
  constructor(
    private readonly invites: EventStaffInvites,
    @Inject(EVENT_STAFF_STORE) private readonly store: EventStaffStore,
    @Inject(INVITATION_TOKENS) private readonly tokens: InvitationTokens,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({ email, ...actor }: Actor & { email: string }): Promise<SentEventStaffInvite> {
    const { userId, weddingId, now } = actor;
    const context = await this.invites.begin({ userId, weddingId, now });
    const to = email.toLowerCase();
    if (await this.store.memberHasEmail({ weddingId, email: to })) throw new AlreadyMemberError();
    const previous = context.rows.find((row) => row.email.toLowerCase() === to);
    if (previous && eventStaffSituation({ ...previous, window: context.window, now }) !== 'expired')
      throw new EventStaffAlreadyInvitedError();
    this.invites.requireRoom({ ...context, now });
    await this.invites.requireDailyQuota({ userId, now });
    // O convite vencido dá lugar ao novo: há um só ativo por e-mail.
    if (previous) await this.store.revoke({ ids: [previous.id], reason: null, now });

    const id = uuidV7({ now: now.getTime() });
    const { token, tokenHash } = this.tokens.generate();
    const expiresAt = inviteDeadline({ now });
    await this.store.insert({
      id,
      weddingId,
      email: to,
      grantedByUserId: userId,
      tokenHash,
      expiresAt,
      now,
    });
    await this.invites.send({
      userId,
      weddingId,
      wedding: context.wedding,
      to,
      token,
      resent: false,
      now,
    });
    await this.log.record({ entry: entry(actor, 'event_staff.invited', id) });
    return { id, email: to, expiresAt: inviteExpiresAt({ expiresAt, window: context.window }) };
  }
}

/** Reenviar (RN04): token novo, e o anterior deixa de valer. */
@Injectable()
export class ResendEventStaffInvite {
  constructor(
    private readonly invites: EventStaffInvites,
    @Inject(EVENT_STAFF_STORE) private readonly store: EventStaffStore,
    @Inject(INVITATION_TOKENS) private readonly tokens: InvitationTokens,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({ id, ...actor }: Actor & { id: string }): Promise<SentEventStaffInvite> {
    const { userId, weddingId, now } = actor;
    const context = await this.invites.begin({ userId, weddingId, now });
    const row = context.rows.find((one) => one.id === id);
    // Só o convite tem o que reenviar.
    if (!row || row.status === 'accepted') throw new EventStaffNotFoundError();
    // O vencido não contava nos 10: reenviar o traz de volta à conta.
    if (eventStaffSituation({ ...row, window: context.window, now }) === 'expired')
      this.invites.requireRoom({ ...context, now });
    await this.invites.requireDailyQuota({ userId, now });

    const { token, tokenHash } = this.tokens.generate();
    const expiresAt = inviteDeadline({ now });
    await this.store.replaceToken({ id, tokenHash, expiresAt, now });
    await this.invites.send({
      userId,
      weddingId,
      wedding: context.wedding,
      to: row.email,
      token,
      resent: true,
      now,
    });
    await this.log.record({ entry: entry(actor, 'event_staff.invite_resent', id) });
    return {
      id,
      email: row.email,
      expiresAt: inviteExpiresAt({ expiresAt, window: context.window }),
    };
  }
}

/** Remover o acesso ou cancelar o convite, a qualquer hora (RN09). */
@Injectable()
export class RemoveEventStaff {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(EVENT_STAFF_STORE) private readonly store: EventStaffStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({ id, ...actor }: Actor & { id: string }): Promise<void> {
    const { userId, weddingId, now } = actor;
    await this.authorization.requireEventDay({ userId, weddingId, action: 'manage_event_staff' });
    await this.store.lockWedding({ weddingId });
    const access = (await this.store.list({ weddingId })).find((row) => row.id === id);
    if (!access) throw new EventStaffNotFoundError();
    await this.store.revoke({ ids: [id], reason: null, now });
    await this.log.record({
      entry: {
        ...entry(actor, 'event_staff.removed', id),
        // O Log diz "Convite cancelado" (Backoffice - acesso RN11).
        ...(access.status === 'pending' ? { data: { pending: true } } : {}),
      },
    });
  }
}
