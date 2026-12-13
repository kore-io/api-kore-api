/** Casamento sem fuso: o de Brasília (Lixeira RN10; Publicação RN12). */
export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

/** Um por fuso: criar o formatador custa dezenas de vezes mais que usá-lo. */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  const known = formatters.get(timeZone);
  if (known) return known;
  // en-CA formata como AAAA-MM-DD.
  const created = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  formatters.set(timeZone, created);
  return created;
}

/** O dia (AAAA-MM-DD) de um instante no fuso do casamento. */
export function localDate({ at, timezone }: { at: Date; timezone: string | null }): string {
  return formatterOf(timezone ?? DEFAULT_TIMEZONE).format(at);
}

/** Dias de calendário entre duas datas AAAA-MM-DD (to − from). */
export function daysBetween({ from, to }: { from: string; to: string }): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
