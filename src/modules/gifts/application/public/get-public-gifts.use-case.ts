import { Inject, Injectable } from '@nestjs/common';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '@/shared/storage/application/object-storage.port';
import {
  PUBLIC_GIFTS_READER,
  type PublicGiftItem,
  type PublicGiftList,
  type PublicGiftsReader,
} from '@/modules/site/application/ports/public-gifts-reader.port';
import { PreviewSessions } from '@/modules/site/application/preview/preview-sessions.service';
import { PublicSiteVisit } from '@/modules/site/application/public-site/public-site-visit.service';
import { giftSectionState, type GiftSectionState } from '@/modules/site/domain/gift-section';
import {
  RsvpSessions,
  type RsvpPartySession,
} from '@/modules/rsvp/application/responses/rsvp-sessions.service';
import { PartySessionInvalidError, RsvpSiteNotLiveError } from '@/modules/rsvp/domain/rsvp.errors';
import {
  DECLARATION_STORE,
  type DeclarationStore,
  type PartyDeclaration,
  type PartySigner,
} from '@/modules/gifts/application/ports/declaration-store.port';
import { GiftSectionUnavailableError } from '@/modules/gifts/domain/gifts.errors';

export type PublicGiftView = Omit<PublicGiftItem, 'image'> & {
  image: { url: string; thumbUrl: string; width: number; height: number } | null;
  /** O último aviso não desfeito do grupo, mesmo oculto (Presentes informados RN05). */
  myDeclaration: { id: string; amountCents: number; createdAt: Date } | null;
};

/** O que só o grupo (ou a prévia como grupo) recebe a mais. */
interface GroupGifts {
  signers: PartySigner[];
  declarations: PartyDeclaration[];
}

export interface PublicGifts {
  state: GiftSectionState;
  items: PublicGiftView[];
  /** Quem pode assinar o aviso; nulo para o visitante. */
  signers: PartySigner[] | null;
  staleCookie: string | null;
}

/**
 * GET /v1/sites/{slug}/gifts (Presentes no site RN01 a RN04, RN09 e RN11): a
 * lista, para o grupo e para o visitante, com o site no ar; na prévia, também
 * no rascunho. O grupo recebe também quem pode assinar e o último aviso dele em
 * cada presente (Presentes informados RN03 e RN05). Seção desligada, ou com chave e sem presente: SECTION_UNAVAILABLE.
 * Nada é gravado, e nada da chave sai aqui.
 */
@Injectable()
export class GetPublicGifts {
  constructor(
    private readonly previews: PreviewSessions,
    private readonly visit: PublicSiteVisit,
    @Inject(PUBLIC_GIFTS_READER) private readonly gifts: PublicGiftsReader,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly sessions: RsvpSessions,
    @Inject(DECLARATION_STORE) private readonly declarations: DeclarationStore,
  ) {}

  async execute({
    slug,
    cookies,
    ip,
    now,
  }: {
    slug: string;
    cookies: Record<string, string | undefined>;
    ip: string;
    now: Date;
  }): Promise<PublicGifts> {
    const preview = await this.previews.within({
      slug,
      cookies,
      now,
      work: async ({ weddingId, claims, role }) => ({
        list: await this.gifts.forPreview({ weddingId, now }),
        group:
          claims.mode === 'party' && claims.partyId
            ? await this.groupGifts({
                weddingId,
                partyId: claims.partyId,
                // A colaboradora não vê valor de aviso nenhum (RN08).
                withDeclarations: role === 'owner',
              })
            : null,
      }),
    });
    if (preview) return this.served({ ...preview.value, staleCookie: null });

    const { site, partyClaims, staleCookie } = await this.visit.execute({ slug, cookies, ip });
    const { weddingId } = site;
    return this.served({
      list: await this.gifts.forSite({ weddingId, now }),
      group: partyClaims && (await this.asGroup({ weddingId, ...partyClaims })),
      staleCookie,
    });
  }

  /** Pela transação do grupo; o grupo que deixou de valer no meio vê o do visitante. */
  private async asGroup(session: RsvpPartySession): Promise<GroupGifts | null> {
    try {
      return await this.sessions.asParty({
        session,
        work: () => this.groupGifts({ ...session, withDeclarations: true }),
      });
    } catch (error) {
      if (error instanceof PartySessionInvalidError || error instanceof RsvpSiteNotLiveError)
        return null;
      throw error;
    }
  }

  private async groupGifts({
    weddingId,
    partyId,
    withDeclarations,
  }: {
    weddingId: string;
    partyId: string;
    withDeclarations: boolean;
  }): Promise<GroupGifts> {
    return {
      signers: await this.declarations.signers({ partyId }),
      declarations: withDeclarations
        ? await this.declarations.latestByGift({ weddingId, partyId })
        : [],
    };
  }

  private served({
    list,
    group,
    staleCookie,
  }: {
    list: PublicGiftList | null;
    group: GroupGifts | null;
    staleCookie: string | null;
  }): PublicGifts {
    const state = list && giftSectionState(list);
    if (!list || !state) throw new GiftSectionUnavailableError();
    const mine = new Map(
      group?.declarations.map(({ giftId, id, amountCents, createdAt }) => [
        giftId,
        { id, amountCents, createdAt },
      ]),
    );
    return {
      state,
      signers: group?.signers ?? null,
      items: list.items.map(({ image, ...item }) => ({
        ...item,
        myDeclaration: mine.get(item.id) ?? null,
        image: image && {
          url: this.storage.publicUrl({ key: image.storageKey }),
          thumbUrl: this.storage.publicUrl({ key: image.thumbKey }),
          width: image.width,
          height: image.height,
        },
      })),
      staleCookie,
    };
  }
}
