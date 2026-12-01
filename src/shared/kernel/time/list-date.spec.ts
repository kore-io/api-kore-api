import { listDateTime } from './list-date';

const at = (iso: string, timezone = 'America/Sao_Paulo') =>
  listDateTime({ at: new Date(iso), timezone });

describe('A data nas listas (decisão 246)', () => {
  it('a hora sem o zero à esquerda e, na hora cheia, sem os minutos', () => {
    expect(at('2026-09-13T10:05:00Z')).toBe('13/09 às 7h05');
    expect(at('2026-09-02T12:00:00Z')).toBe('02/09 às 9h');
    expect(at('2026-09-12T23:14:00Z')).toBe('12/09 às 20h14');
  });

  it('a meia-noite é 0h, no dia que começa', () => {
    expect(at('2026-09-13T03:00:00Z')).toBe('13/09 às 0h');
    expect(at('2026-09-13T03:05:00Z')).toBe('13/09 às 0h05');
  });

  it('no fuso do casamento', () => {
    expect(at('2026-09-13T03:00:00Z', 'America/Rio_Branco')).toBe('12/09 às 22h');
    expect(at('2026-09-13T03:00:00Z', 'America/Noronha')).toBe('13/09 às 1h');
  });
});
