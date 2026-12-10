import { Inject, Injectable } from '@nestjs/common';
import { AFTER_COMMIT, type AfterCommit } from '@/shared/database/after-commit.port';
import type { PartyTransactionContext } from '@/shared/database/tenant-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { RsvpWriteRateLimit } from '@/shared/rate-limit/rsvp-write-rate-limit';
import { daysBetween, localDate } from '@/shared/kernel/time/local-date';
import { deliveryStatusAfter, hasPending } from '@/modules/guests/domain/parties/party-rules';
import {
  ACCESS_IP_LOG_WRITER,
  type AccessIpLogWriter,
} from '@/modules/logs/application/ports/access-ip-log-writer.port';
import { warnAccessIpNotRecorded } from '@/modules/logs/application/warn-access-ip-not-recorded';
import {
  PRODUCT_EVENT_RECORDER,
  type ProductEventRecorder,
} from '@/modules/product-events/application/ports/product-event-recorder.port';
import {
  RSVP_DAILY_LIMIT,
  partyCounts,
  partyRespondedAt,
  planRsvp,
  rsvpState,
  type RsvpAnswer,
} from '@/modules/rsvp/domain/rsvp';
import {
  PreviewReadOnlyError,
  RsvpChangedError,
  RsvpClosedError,
  RsvpInvalidError,
  RsvpLimitError,
  RsvpRateLimitedError,
  PartySessionInvalidError,
} from '@/modules/rsvp/domain/rsvp.errors';
import { RSVP_STORE, type RsvpStore } from '@/modules/rsvp/application/ports/rsvp-store.port';
import {
  NOTIFICATION_DISPATCHER,
  type NotificationDispatcher,
} from '@/modules/notifications/application/ports/notification-dispatcher.port';
import { responseStatsDelta } from './response-stats';
import { RsvpSessions } from './rsvp-sessions.service';
import { rsvpView, type RsvpView } from './rsvp-view';

/**
 * Ids das notificações novas por gravação, um por destinatário: até 2 donos
 * (os 2 noivos, Partner.slot 1 e 2; chk_partners_slot) e a cerimonialista
 * colaboradora (Notificações da cerimonialista RN02). A folga cobre a troca de
 * dono no meio.
 */
const NOTIFICATION_IDS = 4;

/**
 * GET /v1/sites/{slug}/rsvp (RSVP RN01, RN03 e RN08): o formulário do grupo
 * identificado, com as respostas atuais e a `version` do grupo; na prévia
 * como grupo, o mesmo formulário com `state: preview`, só para leitura.
 */
@Injectable()
export class GetRsvp {
  constructor(
    private readonly sessions: RsvpSessions,
    @Inject(RSVP_STORE) private readonly store: RsvpStore,
  ) {}

  async execute({
    slug,
    cookies,
    now,
  }: {
    slug: string;
    cookies: Record<string, string | undefined>;
    now: Date;
  }): Promise<RsvpView> {
    const weddingId = await this.sessions.liveWedding({ slug });
    const preview = await this.sessions.preview({
      slug,
      cookies,
      now,
      work: async ({ claims }) => {
        if (claims.mode !== 'party' || !claims.partyId) return null;
        const party = await this.store.readParty({ partyId: claims.partyId });
        const wedding = await this.store.wedding({ weddingId });
        if (!party || !wedding) return null;
        const guests = await this.store.guests({ partyId: party.id });
        return rsvpView({ party, guests, wedding, state: 'preview' });
      },
    });
    if (preview) return preview.value;

    const session = this.sessions.party({ weddingId, cookies });
    return this.sessions.asPartyToRead({
      session,
      work: async (context) => {
        const party = await this.store.readParty({ partyId: session.partyId });
        if (!party) throw new PartySessionInvalidError();
        const guests = await this.store.guests({ partyId: party.id });
        return rsvpView({ party, guests, wedding: context, state: stateOf({ context, now }) });
      },
    });
  }
}

/**
 * PUT /v1/sites/{slug}/rsvp (RSVP RN04 a RN13), numa transação do grupo:
 * - a prévia não grava (403 PREVIEW_READ_ONLY); sem cookie válido, 401;
 * - limite por IP e grupo (429 RSVP_RATE_LIMITED);
 * - fechado depois do prazo e no pós-evento (409 RSVP_CLOSED);
 * - locks `wedding_stats` → `parties` (ordem da F1, decisão 217); versão velha
 *   é 409 RSVP_CHANGED com as respostas atuais;
 * - a validação que depende do grupo (400 com errors[]);
 * - sem mudança, nada é gravado; com mudança, o teto do dia (429 RSVP_LIMIT,
 *   contado no banco, falha fechada), a RsvpSubmission, os convidados, o
 *   histórico, os números, o status de envio, a versão, a notificação dos
 *   donos (notify_rsvp) e, depois do commit, `primeira_resposta`;
 * - o AccessIpLog de cada gravação (RN12).
 */
@Injectable()
export class SubmitRsvp {
  constructor(
    private readonly sessions: RsvpSessions,
    @Inject(RSVP_STORE) private readonly store: RsvpStore,
    private readonly rateLimit: RsvpWriteRateLimit,
    @Inject(ACCESS_IP_LOG_WRITER) private readonly ipLog: AccessIpLogWriter,
    @Inject(PRODUCT_EVENT_RECORDER) private readonly productEvents: ProductEventRecorder,
    @Inject(AFTER_COMMIT) private readonly afterCommit: AfterCommit,
    @Inject(NOTIFICATION_DISPATCHER) private readonly dispatcher: NotificationDispatcher,
  ) {}

  async execute({
    slug,
    cookies,
    version,
    signedByGuestId,
    answers,
    ip,
    limitIp,
    now,
  }: {
    slug: string;
    cookies: Record<string, string | undefined>;
    version: number;
    signedByGuestId: string;
    answers: readonly RsvpAnswer[];
    /** O IP do cliente para o log de acesso; nulo sem um IP válido (decisão 452). */
    ip: string | null;
    /** O endereço que o limite por IP e grupo conta (RN10). */
    limitIp: string;
    now: Date;
  }): Promise<RsvpView> {
    const weddingId = await this.sessions.liveWeddingToAnswer({ slug });
    const preview = await this.sessions.preview({
      slug,
      cookies,
      now,
      work: () => Promise.resolve(true),
    });
    if (preview) throw new PreviewReadOnlyError();
    const session = this.sessions.party({ weddingId, cookies });
    if ((await this.rateLimit.hit({ ip: limitIp, partyId: session.partyId })).blocked)
      throw new RsvpRateLimitedError();

    return this.sessions.asParty({
      session,
      work: async (context) => {
        const state = stateOf({ context, now });
        if (state !== 'open') throw new RsvpClosedError({ reason: state });

        await this.store.lockStats({ weddingId });
        const party = await this.store.lockParty({ partyId: session.partyId });
        if (!party) throw new PartySessionInvalidError();
        const guests = await this.store.guests({ partyId: party.id });
        if (version !== party.version)
          throw new RsvpChangedError({
            current: rsvpView({ party, guests, wedding: context, state }),
          });

        const plan = planRsvp({
          guests,
          answers,
          signedByGuestId,
          songQuestionEnabled: context.songQuestionEnabled,
          now,
        });
        if (!plan.ok) throw new RsvpInvalidError({ issues: plan.issues });
        // Sem mudança, nada é gravado, nem o acesso (RN07 e RN12; decisão 386(a)).
        if (plan.updates.length === 0) return rsvpView({ party, guests, wedding: context, state });

        if (
          (await this.store.submissionsToday({
            partyId: party.id,
            timezone: context.timezone,
            now,
          })) >= RSVP_DAILY_LIMIT
        )
          throw new RsvpLimitError();

        if (ip) {
          this.afterCommit.schedule(() =>
            this.ipLog.record({
              entry: {
                action: 'rsvp.answered',
                ip,
                occurredAt: now,
                actorKind: 'party',
                partyId: party.id,
              },
            }),
          );
        } else {
          warnAccessIpNotRecorded({ route: 'PUT /v1/sites/{slug}/rsvp' });
        }
        const counts = partyCounts({ guests: plan.guests });
        const submissionId = uuidV7({ now: now.getTime() });
        await this.store.saveSubmission({
          weddingId,
          partyId: party.id,
          submissionId,
          actor: { kind: 'party', signedByGuestId },
          counts,
          updates: plan.updates,
          now,
        });
        await this.store.applyStats({
          weddingId,
          delta: responseStatsDelta({
            updates: plan.updates,
            pendingBefore: hasPending({ members: guests }),
            pendingAfter: hasPending({ members: plan.guests }),
          }),
        });
        const deliveryStatus = deliveryStatusAfter({
          current: party.deliveryStatus,
          firstViewedAt: party.firstViewedAt,
          members: plan.guests,
          afterResponse: true,
        });
        await this.store.markResponded({
          partyId: party.id,
          deliveryStatus,
          respondedAt: partyRespondedAt({
            guests: plan.guests,
            responded: deliveryStatus === 'responded',
          }),
          actor: { kind: 'party', signedByGuestId },
        });
        const notified = await this.store.notify({
          submissionId,
          notificationIds: Array.from({ length: NOTIFICATION_IDS }, (_, index) =>
            uuidV7({ now: now.getTime() + index }),
          ),
        });
        // E-mail e push saem por job depois do commit (Central RN02); o worker
        // escolhe os textos e a preferência pelo papel de cada um (RN07 da F6).
        this.afterCommit.schedule(() =>
          this.dispatcher.notified({
            weddingId,
            userIds: [...notified.recipients, ...notified.plannerRecipients],
          }),
        );
        if (notified.firstResponse && context.publishedAt) {
          const days = daysBetween({
            from: localDate({ at: new Date(context.publishedAt), timezone: context.timezone }),
            to: localDate({ at: now, timezone: context.timezone }),
          });
          this.afterCommit.schedule(() =>
            this.productEvents.record({
              event: {
                name: 'primeira_resposta',
                weddingId,
                props: { dias_desde_publicacao: days },
              },
              occurredAt: now,
            }),
          );
        }
        return rsvpView({
          party: { ...party, version: party.version + 1 },
          guests: plan.guests,
          wedding: context,
          state,
        });
      },
    });
  }
}

function stateOf({ context, now }: { context: PartyTransactionContext; now: Date }) {
  return rsvpState({
    status: context.status,
    rsvpDeadline: context.rsvpDeadline,
    timezone: context.timezone,
    now,
  });
}
