import { eventWindow } from '@/modules/access/domain/event-staff/event-staff';

/** Quem do grupo marcou Vou, com a mesa de cada um (nula sem mesa). */
export interface ConfirmedSeat {
  name: string;
  table: string | null;
}

/** O que o cartão da mesa mostra: uma linha só, ou nome por nome (RN03). */
export type SiteTable = { together: string } | { guests: { name: string; table: string }[] };

/**
 * RN03: "junto" só quando todos os que marcaram Vou estão na mesma mesa; senão,
 * nome por nome, só quem tem mesa. Ninguém sentado: sem cartão.
 */
export function siteTable({
  confirmed,
}: {
  confirmed: readonly ConfirmedSeat[];
}): SiteTable | null {
  const seated = confirmed.flatMap(({ name, table }) => (table ? [{ name, table }] : []));
  if (seated.length === 0) return null;
  const together =
    seated.length === confirmed.length && seated.every(({ table }) => table === seated[0].table);
  return together ? { together: seated[0].table } : { guests: seated };
}

export interface EventDate {
  /** AAAA-MM-DD; sem data não há janela. */
  eventDate: string | null;
  timezone: string | null;
}

function windowOf({ eventDate, timezone }: EventDate) {
  return eventWindow({
    eventDate: eventDate ? new Date(`${eventDate}T00:00:00Z`) : null,
    timezone,
  });
}

/** Da véspera às 00:00 ao dia seguinte às 12:00 (RN05 e RN07). Sem data, nunca. */
export function isWithinEventWindow({ now, ...wedding }: EventDate & { now: Date }): boolean {
  const window = windowOf(wedding);
  return window !== null && now >= window.start && now < window.end;
}

/** A mesa vale até o fim da janela; sem data, vale sempre (RN04). */
export function isAfterEventWindow({ now, ...wedding }: EventDate & { now: Date }): boolean {
  const window = windowOf(wedding);
  return window !== null && now >= window.end;
}

export const SITE_PHASES = ['before', 'after'] as const;
export type SitePhase = (typeof SITE_PHASES)[number];

/**
 * "Depois da festa" começa às 12:00 do dia seguinte, no fuso do casamento, o
 * fim da janela (Agradecimento RN03). Sem data, nunca (RN10).
 */
export function sitePhase(when: EventDate & { now: Date }): SitePhase {
  return isAfterEventWindow(when) ? 'after' : 'before';
}

export interface SiteMoment {
  phase: SitePhase;
  inEventWindow: boolean;
}

/**
 * A fase e a janela do site (RN03). `forced` é a escolha Antes · Depois da
 * prévia (RN06): vale só com data, e diferente da real não há janela.
 */
export function siteMoment({
  forced = null,
  ...when
}: EventDate & { now: Date; forced?: SitePhase | null }): SiteMoment {
  const real = sitePhase(when);
  const phase = when.eventDate && forced ? forced : real;
  return { phase, inEventWindow: phase === real && isWithinEventWindow(when) };
}
