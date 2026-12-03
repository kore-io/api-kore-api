import { maskEmail } from '@/modules/guests/domain/parties/email';
import { maskPhone } from '@/modules/guests/domain/parties/phone';
import type {
  PartyDetailsRow,
  PartyGuestRow,
  PartyHistoryEntry,
} from '@/modules/guests/application/ports/party-reader.port';
import type { PartyLinks } from '@/modules/guests/application/ports/party-links.port';

/** O grupo como o Painel e o Editar grupo leem (GET /parties/:partyId; RN14). */
export interface PartyView {
  id: string;
  name: string;
  version: number;
  contactGuestId: string | null;
  plusOneSlots: number;
  internalNote: string | null;
  tags: PartyDetailsRow['tags'];
  link: { url: string | null; regeneratedAt: Date | null };
  deliveryStatus: PartyDetailsRow['deliveryStatus'];
  /** Com o telefone e o e-mail inteiros (o Editar grupo) e mascarados (o painel; 202(3)). */
  guests: (PartyGuestRow & { phoneMasked: string | null; emailMasked: string | null })[];
  /** Envios, visualização e respostas, os 50 mais recentes (Prazo RN05). */
  history: PartyHistoryEntry[];
}

export function toPartyView({
  row,
  links,
}: {
  row: PartyDetailsRow;
  links: PartyLinks;
}): PartyView {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    contactGuestId: row.contactGuestId,
    plusOneSlots: row.plusOneSlots,
    internalNote: row.internalNote,
    tags: row.tags,
    link: {
      url:
        row.linkToken === null ? null : links.url({ slug: row.weddingSlug, token: row.linkToken }),
      regeneratedAt: row.linkRegeneratedAt,
    },
    deliveryStatus: row.deliveryStatus,
    guests: row.guests.map((guest) => ({
      ...guest,
      phoneMasked: guest.phone ? maskPhone({ e164: guest.phone }) : null,
      emailMasked: guest.email ? maskEmail({ email: guest.email }) : null,
    })),
    history: row.history,
  };
}
