import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_TIMEZONE } from '@/shared/kernel/time/local-date';
import { IpFailureLimit } from '@/shared/rate-limit/ip-failure-limit';
import {
  EVENT_STAFF_INVITATION_FAILURES_PER_MINUTE,
  EVENT_STAFF_INVITATION_THROTTLER,
} from '@/shared/rate-limit/rate-limits';
import {
  EVENT_STAFF_STORE,
  type EventStaffInvitation,
  type EventStaffStore,
} from '@/modules/access/application/ports/event-staff-store.port';
import { EVENT_STAFF_TERMS_VERSION } from '@/modules/access/application/ports/event-staff-terms-version.port';
import {
  INVITATION_TOKENS,
  type InvitationTokens,
} from '@/modules/access/application/ports/invitation-tokens.port';
import { TERMS_VERSION } from '@/modules/access/application/ports/terms-version.port';
import { InvitationInvalidError } from '@/modules/access/domain/access.errors';
import { EventStaffInvitationRateLimitedError } from '@/modules/access/domain/event-staff/event-staff.errors';
import {
  eventWindow,
  inviteExpiresAt,
  type EventWindow,
} from '@/modules/access/domain/event-staff/event-staff';
import { firstName } from '@/modules/access/domain/invitations/access-invitation';

export interface EventStaffInvitationView {
  wedding: {
    names: string;
    eventDate: Date | null;
    timezone: string;
    city: string | null;
    state: string | null;
  };
  invitedBy: string;
  invitedByAccountDeleted: boolean;
  window: EventWindow | null;
  terms: {
    termsVersion: string;
    termsAccepted: boolean;
    confidentialityVersion: string;
    confidentialityAccepted: boolean;
  };
  needsName: boolean;
  sessionEmailMismatch: boolean;
}

/** Convite vencido, usado, cancelado ou substituído (RN04): nada do casamento. */
export function requireValidInvitation({
  invitation,
  now,
}: {
  invitation: EventStaffInvitation | null;
  now: Date;
}): EventStaffInvitation {
  // Token desconhecido (ou substituído por um reenvio): o mesmo do usado.
  if (!invitation) throw new InvitationInvalidError({ reason: 'used' });
  if (invitation.revokedAt) throw new InvitationInvalidError({ reason: 'revoked' });
  if (invitation.status === 'accepted') throw new InvitationInvalidError({ reason: 'used' });
  const window = eventWindow(invitation);
  if (inviteExpiresAt({ expiresAt: invitation.expiresAt, window }) <= now)
    throw new InvitationInvalidError({ reason: 'expired' });
  return invitation;
}

/** O que a pessoa vê antes de aceitar (GET /v1/event-staff-invitations/{token}). */
@Injectable()
export class GetEventStaffInvitation {
  constructor(
    @Inject(EVENT_STAFF_STORE) private readonly store: EventStaffStore,
    @Inject(INVITATION_TOKENS) private readonly tokens: InvitationTokens,
    @Inject(TERMS_VERSION) private readonly termsVersion: string,
    @Inject(EVENT_STAFF_TERMS_VERSION) private readonly confidentialityVersion: string,
    private readonly failures: IpFailureLimit,
  ) {}

  async execute({
    token,
    sessionUserId,
    ip,
    now,
  }: {
    token: string;
    sessionUserId: string | null;
    ip: string;
    now: Date;
  }): Promise<EventStaffInvitationView> {
    const limit = { throttler: EVENT_STAFF_INVITATION_THROTTLER, ip };
    if (
      await this.failures.isBlocked({
        ...limit,
        limit: EVENT_STAFF_INVITATION_FAILURES_PER_MINUTE,
      })
    )
      throw new EventStaffInvitationRateLimitedError();

    const found = await this.store.invitationByToken({ tokenHash: this.tokens.hash({ token }) });
    let invitation: EventStaffInvitation;
    try {
      invitation = requireValidInvitation({ invitation: found, now });
    } catch (error) {
      // Conta só a falha: quem abre o link certo não é barrado.
      await this.failures.recordFailure(limit);
      throw error;
    }

    const account = sessionUserId ? await this.store.account({ userId: sessionUserId }) : null;
    return {
      wedding: {
        names: invitation.partnerNames.map((name) => firstName({ name })).join(' & '),
        eventDate: invitation.eventDate,
        timezone: invitation.timezone ?? DEFAULT_TIMEZONE,
        city: invitation.city,
        state: invitation.state,
      },
      invitedBy: invitation.inviterDeleted ? '' : firstName({ name: invitation.inviterName ?? '' }),
      invitedByAccountDeleted: invitation.inviterDeleted,
      window: eventWindow(invitation),
      terms: {
        termsVersion: this.termsVersion,
        termsAccepted: account?.termsVersion === this.termsVersion,
        confidentialityVersion: this.confidentialityVersion,
        confidentialityAccepted: account?.confidentialityVersion === this.confidentialityVersion,
      },
      needsName: account !== null && !account.name,
      sessionEmailMismatch:
        account !== null && account.email.toLowerCase() !== invitation.email.toLowerCase(),
    };
  }
}
