import { Inject, Injectable } from '@nestjs/common';
import { GiftWithdrawRateLimit } from '@/shared/rate-limit/gift-withdraw-rate-limit';
import { RsvpSessions } from '@/modules/rsvp/application/responses/rsvp-sessions.service';
import { PartySessionInvalidError, PreviewReadOnlyError } from '@/modules/rsvp/domain/rsvp.errors';
import {
  DECLARATION_STORE,
  type DeclarationStore,
} from '@/modules/gifts/application/ports/declaration-store.port';
import {
  DeclarationLimitError,
  DeclarationNotFoundError,
  PixKeyUnavailableError,
} from '@/modules/gifts/domain/gifts.errors';

/**
 * DELETE /v1/sites/{slug}/gift-declarations/{id} (Presentes informados RN05 e
 * RN15): o Desfazer, por quem tem o link do grupo, enquanto o presente está na
 * lista, mesmo que o casal tenha ocultado o aviso. Limite de 20 por minuto por
 * IP e grupo.
 */
@Injectable()
export class WithdrawDeclaration {
  constructor(
    private readonly sessions: RsvpSessions,
    @Inject(DECLARATION_STORE) private readonly store: DeclarationStore,
    private readonly rateLimit: GiftWithdrawRateLimit,
  ) {}

  async execute({
    slug,
    cookies,
    declarationId,
    ip,
    now,
  }: {
    slug: string;
    cookies: Record<string, string | undefined>;
    declarationId: string;
    ip: string;
    now: Date;
  }): Promise<void> {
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
    if ((await this.rateLimit.hit({ ip, partyId })).blocked) throw new DeclarationLimitError();

    await this.sessions.asParty({
      session,
      work: async () => {
        if (!(await this.store.lockParty({ weddingId, partyId })))
          throw new PartySessionInvalidError();
        const declaration = await this.store.active({ weddingId, partyId, declarationId });
        const gift = declaration?.giftId
          ? await this.store.listedGift({ giftId: declaration.giftId, now })
          : null;
        if (!gift) throw new DeclarationNotFoundError();
        if (!gift.hasKey) throw new PixKeyUnavailableError();
        if (!(await this.store.withdraw({ declarationId, now })))
          throw new DeclarationNotFoundError();
        await this.store.forgetNotification({ declarationId });
      },
    });
  }
}
