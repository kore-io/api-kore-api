import { Inject, Injectable } from '@nestjs/common';
import { AFTER_COMMIT, type AfterCommit } from '@/shared/database/after-commit.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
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
  NOTIFICATION_DISPATCHER,
  type NotificationDispatcher,
} from '@/modules/notifications/application/ports/notification-dispatcher.port';
import { RsvpSessions } from '@/modules/rsvp/application/responses/rsvp-sessions.service';
import { PartySessionInvalidError, PreviewReadOnlyError } from '@/modules/rsvp/domain/rsvp.errors';
import {
  DECLARATION_STORE,
  type DeclarationStore,
  type PartyDeclaration,
} from '@/modules/gifts/application/ports/declaration-store.port';
import {
  DECLARATIONS_PER_PARTY_PER_HOUR,
  declarationHash,
  declarationMessage,
} from '@/modules/gifts/domain/declaration';
import {
  DeclarationKeyReusedError,
  DeclarationLimitError,
  DeclarationSignerInvalidError,
  GiftNotFoundError,
  PixKeyUnavailableError,
} from '@/modules/gifts/domain/gifts.errors';

const HOUR_MS = 60 * 60 * 1000;
/**
 * Ids das notificações novas por aviso, uma por pessoa dona: até os 2 noivos
 * (chk_partners_slot), com a folga da troca de dono no meio, como no RSVP.
 */
const NOTIFICATION_IDS = 4;

/**
 * POST /v1/sites/{slug}/gifts/{giftId}/declarations (Presentes informados RN01
 * a RN04, RN14 e RN15), o "Já fiz o Pix", numa transação do grupo:
 * - a prévia não grava (403 PREVIEW_READ_ONLY); sem cookie válido, 401;
 * - com o grupo travado, a repetição do mesmo envio devolve o aviso original,
 *   mesmo desfeito ou com o presente já fora da lista; outro corpo na mesma
 *   chave é 422;
 * - 10 por grupo por hora, contados no banco, com os desfeitos;
 * - o presente na lista e a chave em vigor; quem assina é do grupo;
 * - grava o aviso com o título do presente e a notificação das pessoas donas
 *   (RN10); depois do commit, o e-mail e o push, o AccessIpLog e, no primeiro
 *   do casamento, `primeiro_presente_informado`.
 */
@Injectable()
export class DeclareGift {
  constructor(
    private readonly sessions: RsvpSessions,
    @Inject(DECLARATION_STORE) private readonly store: DeclarationStore,
    @Inject(ACCESS_IP_LOG_WRITER) private readonly ipLog: AccessIpLogWriter,
    @Inject(PRODUCT_EVENT_RECORDER) private readonly productEvents: ProductEventRecorder,
    @Inject(AFTER_COMMIT) private readonly afterCommit: AfterCommit,
    @Inject(NOTIFICATION_DISPATCHER) private readonly dispatcher: NotificationDispatcher,
  ) {}

  async execute({
    slug,
    cookies,
    giftId,
    idempotencyKey,
    signedByGuestId,
    amountCents,
    message,
    ip,
    now,
  }: {
    slug: string;
    cookies: Record<string, string | undefined>;
    giftId: string;
    idempotencyKey: string;
    signedByGuestId: string;
    amountCents: number;
    message: string | null | undefined;
    /** O IP do cliente para o log de acesso; nulo sem um IP válido (decisões 452 e 453). */
    ip: string | null;
    now: Date;
  }): Promise<PartyDeclaration> {
    const preview = await this.sessions.preview({
      slug,
      cookies,
      now,
      work: () => Promise.resolve(true),
    });
    if (preview) throw new PreviewReadOnlyError();
    const weddingId = await this.sessions.liveWeddingToAnswer({ slug });
    const session = this.sessions.party({ weddingId, cookies });
    const { partyId } = session;
    const content = {
      signedByGuestId,
      amountCents,
      message: declarationMessage({ value: message }),
    };
    const requestHash = declarationHash({ partyId, giftId, content });

    return this.sessions.asParty({
      session,
      work: async () => {
        if (!(await this.store.lockParty({ weddingId, partyId })))
          throw new PartySessionInvalidError();
        const sent = await this.store.byIdempotencyKey({ weddingId, partyId, idempotencyKey });
        if (sent) {
          const { requestHash: original, ...declaration } = sent;
          if (original !== requestHash) throw new DeclarationKeyReusedError();
          return declaration;
        }
        const since = new Date(now.getTime() - HOUR_MS);
        if (
          (await this.store.countSince({ weddingId, partyId, since })) >=
          DECLARATIONS_PER_PARTY_PER_HOUR
        )
          throw new DeclarationLimitError();
        const gift = await this.store.listedGift({ giftId, now });
        if (!gift) throw new GiftNotFoundError();
        if (!gift.hasKey) throw new PixKeyUnavailableError();
        const signers = await this.store.signers({ partyId });
        if (!signers.some((signer) => signer.id === signedByGuestId))
          throw new DeclarationSignerInvalidError();

        const declaration: PartyDeclaration = {
          id: uuidV7({ now: now.getTime() }),
          giftId,
          giftTitle: gift.title,
          ...content,
          createdAt: now,
        };
        const created = await this.store.create({
          declaration: { ...declaration, giftId, weddingId, partyId, idempotencyKey, requestHash },
        });
        // A chave é de um aviso de outro grupo, que este não lê.
        if (!created) throw new DeclarationKeyReusedError();
        const owners = await this.store.notify({
          declarationId: declaration.id,
          notificationIds: Array.from({ length: NOTIFICATION_IDS }, (_, index) =>
            uuidV7({ now: now.getTime() + index }),
          ),
        });
        // E-mail e push saem por job depois do commit (RN11).
        this.afterCommit.schedule(() =>
          this.dispatcher.notified({ weddingId, userIds: owners, type: 'gift' }),
        );
        if (await this.store.markFirstDeclaration({ weddingId, now }))
          this.afterCommit.schedule(() =>
            this.productEvents.record({
              event: { name: 'primeiro_presente_informado', weddingId },
              occurredAt: now,
            }),
          );
        if (ip) {
          this.afterCommit.schedule(() =>
            this.ipLog.record({
              entry: {
                action: 'gift.declared',
                ip,
                occurredAt: now,
                actorKind: 'party',
                partyId,
              },
            }),
          );
        } else {
          warnAccessIpNotRecorded({ route: 'POST /v1/sites/{slug}/gifts/{giftId}/declarations' });
        }
        return declaration;
      },
    });
  }
}
