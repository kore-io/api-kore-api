import { SiteDraftError, SiteNotFoundError } from '@/modules/site/domain/site.errors';
import { toHttpError as toRsvpHttpError } from '@/modules/rsvp/presentation/errors/rsvp-http-errors';
import { toHttpError } from './gifts-http-errors';

/**
 * Os erros de informar e desfazer no site (Presentes informados RN15): os da
 * escrita do grupo seguem o RSVP; o rascunho responde como o endereço que não
 * existe, como no código Pix.
 */
export function toSiteWriteError(error: unknown): unknown {
  const known = error instanceof SiteDraftError ? new SiteNotFoundError() : error;
  return toHttpError(toRsvpHttpError(known));
}
