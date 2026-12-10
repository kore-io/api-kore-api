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
