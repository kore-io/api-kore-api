import { endDateRange } from '@/modules/site/domain/publication';
import { localDate } from '@/shared/kernel/time/local-date';
import { addMonths } from '@/modules/billing/domain/payments/pricing';

/** Os status que a cortesia estende (Backoffice - cobrança RN06; também bloqueado). */
const EXTENDABLE = ['published', 'post_event', 'grace', 'expired'];
/** Os meses que o pedido aceita (o CourtesyBody). */
export const COURTESY_MONTHS = { min: 1, max: 12 };

export interface CourtesyTarget {
  status: string;
  /** AAAA-MM-DD, como o eventDate. */
  endDate: string | null;
  eventDate: string | null;
  timezone: string | null;
  now: Date;
}

/**
 * De onde a cortesia conta (RN06; decisões 73 e 80): da endDate, ou de hoje se
 * expirado. Nulo quando o casamento não a aceita.
 */
export function courtesyStart({
  status,
  endDate,
  timezone,
  now,
}: CourtesyTarget): { previousEndDate: string; from: string } | null {
  if (!EXTENDABLE.includes(status) || !endDate) return null;
  return {
    previousEndDate: endDate,
    from: status === 'expired' ? localDate({ at: now, timezone }) : endDate,
  };
}

/**
 * O que o Dialog da cortesia mostra antes de enviar (decisão 420(7)): cada
 * quantidade de meses que cabe no limite, com a nova data, e o limite. Nulo
 * quando o pedido seria recusado qualquer que fosse a quantidade.
 */
export function courtesyOptions(
  target: CourtesyTarget,
): { options: { months: number; newEndDate: string }[]; maxEndDate: string } | null {
  const start = courtesyStart(target);
  const range = endDateRange({ eventDate: target.eventDate, timezone: target.timezone });
  if (!start || !range) return null;
  const options = [];
  for (let months = COURTESY_MONTHS.min; months <= COURTESY_MONTHS.max; months++) {
    const newEndDate = addMonths({ day: start.from, months });
    if (newEndDate > range.max) break;
    options.push({ months, newEndDate });
  }
  return { options, maxEndDate: range.max };
}
