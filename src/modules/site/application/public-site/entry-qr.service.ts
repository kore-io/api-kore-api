import { Inject, Injectable } from '@nestjs/common';
import { PARTY_LINKS, type PartyLinks } from '@/modules/guests/application/ports/party-links.port';
import { QR_RENDERER, type QrRenderer } from '@/modules/rsvp/application/ports/qr-renderer.port';
import {
  PUBLIC_SITE_READER,
  type PublicSiteReader,
} from '@/modules/site/application/ports/public-site-reader.port';

/**
 * O QR da entrada (Mesa e QR no site RN06): o link do grupo, o mesmo do convite
 * impresso, em SVG. Só o ramo do grupo identificado chama; a prévia não passa
 * por aqui e nunca lê o token (decisão 407).
 */
@Injectable()
export class EntryQr {
  constructor(
    @Inject(PUBLIC_SITE_READER) private readonly reader: PublicSiteReader,
    @Inject(PARTY_LINKS) private readonly links: PartyLinks,
    @Inject(QR_RENDERER) private readonly renderer: QrRenderer,
  ) {}

  async of({
    slug,
    weddingId,
    partyId,
    linkVersion,
  }: {
    slug: string;
    weddingId: string;
    partyId: string;
    linkVersion: number;
  }): Promise<{ svg: string } | null> {
    const token = await this.reader.entryToken({ weddingId, partyId, linkVersion });
    const url = token ? this.links.url({ slug, token }) : null;
    return url ? { svg: await this.renderer.svg({ url }) } : null;
  }
}
