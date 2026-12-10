import { zonedInstant } from './zoned-instant';

describe('zonedInstant', () => {
  it.each([
    ['2026-11-13', 0, 'America/Sao_Paulo', '2026-11-13T03:00:00.000Z'],
    ['2026-11-15', 12, 'America/Sao_Paulo', '2026-11-15T15:00:00.000Z'],
    ['2026-11-13', 0, 'America/Manaus', '2026-11-13T04:00:00.000Z'],
    ['2026-11-13', 0, 'America/Rio_Branco', '2026-11-13T05:00:00.000Z'],
    ['2026-11-13', 0, null, '2026-11-13T03:00:00.000Z'],
  ])('%s às %ih em %s', (date, hour, timezone, expected) => {
    expect(zonedInstant({ date, hour, timezone }).toISOString()).toBe(expected);
  });
});
