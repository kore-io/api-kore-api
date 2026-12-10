import { Inject, Injectable } from '@nestjs/common';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  EVENT_STAFF_STORE,
  type EventStaffStore,
} from '@/modules/access/application/ports/event-staff-store.port';
import { EVENT_STAFF_TERMS_VERSION } from '@/modules/access/application/ports/event-staff-terms-version.port';
import {
  INVITATION_TOKENS,
  type InvitationTokens,
} from '@/modules/access/application/ports/invitation-tokens.port';
import { TERMS_VERSION } from '@/modules/access/application/ports/terms-version.port';
import {
  USER_ACCOUNT_NAMES,
  type UserAccountNames,
} from '@/modules/access/application/ports/user-account-names.port';
import {
  WEDDING_WRITE_STATE,
  type WeddingWriteState,
} from '@/modules/access/application/ports/wedding-write-state.port';
import {
  AlreadyMemberError,
  InvitationInvalidError,
  SessionExpiredError,
  TermsVersionOutdatedError,
  WeddingBlockedError,
  WeddingDeletionScheduledError,
} from '@/modules/access/domain/access.errors';
import {
  EventStaffAcceptanceMissingError,
  EventStaffEmailMismatchError,
} from '@/modules/access/domain/event-staff/event-staff.errors';
import {
  eventWindow,
  maskInvitedEmail,
  type EventWindow,
} from '@/modules/access/domain/event-staff/event-staff';
import { cleanText } from '@/modules/access/domain/weddings/wedding-signup';
import { RevokeEventStaff } from './revoke-event-staff.service';
import { requireValidInvitation } from './get-event-staff-invitation.use-case';

/**
 * O aceite (RN04): o mesmo e-mail convidado, os Termos e a confidencialidade
 * (uma vez por versão) e o nome, quando a conta não tem. Não cria perfil nem
 * vínculo.
 */
@Injectable()
export class AcceptEventStaffInvitation {
  constructor(
    @Inject(EVENT_STAFF_STORE) private readonly store: EventStaffStore,
    @Inject(INVITATION_TOKENS) private readonly tokens: InvitationTokens,
    @Inject(TERMS_VERSION) private readonly currentTerms: string,
    @Inject(EVENT_STAFF_TERMS_VERSION) private readonly currentConfidentiality: string,
    @Inject(USER_ACCOUNT_NAMES) private readonly accountNames: UserAccountNames,
    @Inject(WEDDING_WRITE_STATE) private readonly writeState: WeddingWriteState,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
    private readonly revocations: RevokeEventStaff,
  ) {}

  async execute({
    token,
    userId,
    name,
    termsVersion,
    confidentialityVersion,
    ip,
    now,
  }: {
    token: string;
    userId: string;
    name: string | null;
    termsVersion: string | null;
    confidentialityVersion: string | null;
    ip: string | null;
    now: Date;
  }): Promise<{ weddingId: string; window: EventWindow | null }> {
    const tokenHash = this.tokens.hash({ token });
    const found = requireValidInvitation({
      invitation: await this.store.invitationByToken({ tokenHash }),
      now,
    });
    const { weddingId } = found;
    await this.store.lockWedding({ weddingId });
    // Relido sob a trava: a remoção ou o reenvio que chegou antes vale.
    const invitation = requireValidInvitation({
      invitation: await this.store.invitationByToken({ tokenHash }),
      now,
    });
    const account = await this.store.account({ userId });
    if (!account) throw new SessionExpiredError();
    if (account.email.toLowerCase() !== invitation.email.toLowerCase())
      throw new EventStaffEmailMismatchError(maskInvitedEmail({ email: invitation.email }));
    const block = await this.writeState.blockOfInvitedWedding({ weddingId });
    if (block === 'blocked') throw new WeddingBlockedError();
    if (block === 'deletion_scheduled') throw new WeddingDeletionScheduledError();
    if (await this.store.isMember({ weddingId, userId })) throw new AlreadyMemberError();

    const texts = [
      {
        field: 'termsVersion',
        accepted: account.termsVersion,
        current: this.currentTerms,
        sent: termsVersion,
      },
      {
        field: 'confidentialityVersion',
        accepted: account.confidentialityVersion,
        current: this.currentConfidentiality,
        sent: confidentialityVersion,
      },
    ].filter(({ accepted, current }) => accepted !== current);
    // Versão errada, ou quem aceitou a antiga e não marcou a nova: os termos mudaram.
    if (texts.some(({ accepted, current, sent }) => (sent ? sent !== current : accepted !== null)))
      throw new TermsVersionOutdatedError();
    const cleanName = name ? cleanText({ value: name }) : null;
    const missing = [
      ...texts.filter(({ sent }) => !sent).map(({ field }) => field),
      ...(!account.name && !cleanName ? ['name'] : []),
    ];
    if (missing.length > 0) throw new EventStaffAcceptanceMissingError(missing);

    if (!account.name && cleanName) await this.accountNames.setName({ userId, name: cleanName });
    const accepting = (field: string) => texts.some((text) => text.field === field);
    await this.store.recordTerms({
      userId,
      termsVersion: accepting('termsVersion') ? this.currentTerms : null,
      confidentialityVersion: accepting('confidentialityVersion')
        ? this.currentConfidentiality
        : null,
      now,
    });
    const accepted = await this.store.accept({ tokenHash, now });
    if (!accepted) throw new InvitationInvalidError({ reason: 'used' });
    const { id, replaced } = accepted;
    await this.revocations.replacedByNewInvite({
      ids: replaced,
      weddingId,
      actorUserId: userId,
      ip,
      now,
    });
    await this.log.record({
      entry: {
        action: 'event_staff.accepted',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'event_staff_access',
        entityId: id,
        data: {
          termsVersion: this.currentTerms,
          confidentialityVersion: this.currentConfidentiality,
          actorRole: 'event_staff',
        },
        ...(ip ? { ip } : {}),
      },
    });
    return { weddingId, window: eventWindow(invitation) };
  }
}
