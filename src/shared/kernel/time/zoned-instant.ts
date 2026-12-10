import { DEFAULT_TIMEZONE } from './local-date';

/** Quanto o relógio do fuso está à frente do UTC naquele instante, em ms. */
function offsetAt({ at, timezone }: { at: Date; timezone: string }): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** O instante de uma hora cheia num dia (AAAA-MM-DD) do fuso. */
export function zonedInstant({
  date,
  hour,
  timezone,
}: {
  date: string;
  hour: number;
  timezone: string | null;
}): Date {
  const zone = timezone ?? DEFAULT_TIMEZONE;
  const wall = Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);
  const guess = wall - offsetAt({ at: new Date(wall), timezone: zone });
  // De novo com o desvio do instante achado: a virada do horário de verão.
  return new Date(wall - offsetAt({ at: new Date(guess), timezone: zone }));
}
