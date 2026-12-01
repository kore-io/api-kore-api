import { Inject, Injectable } from '@nestjs/common';
import {
  SiteDraftError,
  SiteLookupRateLimitedError,
  SiteNotFoundError,
} from '@/modules/site/domain/site.errors';
import { IpFailureLimit } from '@/shared/rate-limit/ip-failure-limit';
import {
  SITE_LOOKUP_FAILURES_PER_MINUTE,
  SITE_LOOKUP_THROTTLER,
} from '@/shared/rate-limit/rate-limits';
import { requireLiveSite } from '@/modules/site/domain/public-site';
import {
  PARTY_COOKIES,
  type PartyCookieClaims,
  type PartyCookies,
} from '@/modules/site/application/ports/party-cookies.port';
import {
  PUBLIC_SITE_READER,
  type PartySiteView,
  type PublicSiteReader,
  type PublicSiteRow,
} from '@/modules/site/application/ports/public-site-reader.port';

export interface PublicSiteVisitor {
  site: Extract<PublicSiteRow, { live: true }>;
  /** O grupo do cookie assinado; nulo para o visitante. */
  party: PartySiteView | null;
  /** O que o cookie do grupo diz, para a transação dele; nulo para o visitante. */
  partyClaims: PartyCookieClaims | null;
  /** O cookie de grupo que deixou de valer, para o navegador apagar. */
  staleCookie: string | null;
}

/**
 * Quem chega ao site no ar pelo endereço (Site público RN04 a RN06): o grupo do
 * cookie, se ainda vale, ou o visitante. O limite `site_lookup` (decisões 306(2)
 * e 307(1)) vale só para o visitante sem cookie válido: conta só o
 * SITE_NOT_FOUND e o SITE_DRAFT; acima, 429. Expirado e bloqueado não contam.
 */
@Injectable()
export class PublicSiteVisit {
  constructor(
    @Inject(PUBLIC_SITE_READER) private readonly reader: PublicSiteReader,
    @Inject(PARTY_COOKIES) private readonly partyCookies: PartyCookies,
    private readonly failures: IpFailureLimit,
  ) {}

  async execute({
    slug,
    cookies,
    ip,
  }: {
    slug: string;
    cookies: Record<string, string | undefined>;
    ip: string;
  }): Promise<PublicSiteVisitor> {
    const site = await this.reader.bySlug({ slug });
    const { party, claims, cookieName, cookie } = await this.partyOf({ site, cookies });

    // Só o visitante sem cookie válido entra no limite (decisão 307(1)).
    if (!party) {
      const limit = { throttler: SITE_LOOKUP_THROTTLER, ip };
      if (await this.failures.isBlocked({ ...limit, limit: SITE_LOOKUP_FAILURES_PER_MINUTE }))
        throw new SiteLookupRateLimitedError();
      try {
        requireLiveSite(site);
      } catch (error) {
        if (error instanceof SiteNotFoundError || error instanceof SiteDraftError)
          await this.failures.recordFailure(limit);
        throw error;
      }
    }
    // Com o grupo, o site está no ar: a asserção é só para o tipo.
    requireLiveSite(site);

    return {
      site,
      party,
      partyClaims: party ? claims : null,
      staleCookie: cookie && !party ? cookieName : null,
    };
  }

  /**
   * O grupo do cookie assinado, se ainda vale (ADR-36, item 2). Só no site no
   * ar: fora dele a leitura não traz o casamento, e o cookie não dá nada.
   */
  private async partyOf({
    site,
    cookies,
  }: {
    site: PublicSiteRow | null;
    cookies: Record<string, string | undefined>;
  }): Promise<{
    party: PartySiteView | null;
    claims: PartyCookieClaims | null;
    cookieName: string | null;
    cookie?: string;
  }> {
    if (!site?.live) return { party: null, claims: null, cookieName: null };
    const cookieName = this.partyCookies.name({ weddingId: site.weddingId });
    const cookie = cookies[cookieName];
    const claims = cookie
      ? this.partyCookies.verify({ weddingId: site.weddingId, value: cookie })
      : null;
    const party = claims
      ? await this.reader.partyView({ weddingId: site.weddingId, ...claims })
      : null;
    return { party, claims, cookieName, cookie };
  }
}
