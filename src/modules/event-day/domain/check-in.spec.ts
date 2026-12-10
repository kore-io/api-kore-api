import { checkInState, searchPattern, type CheckInWedding } from './check-in';

// Casamento em 14/11/2026 em São Paulo: janela de 13/11 00:00 a 15/11 12:00.
const published: CheckInWedding = {
  status: 'published',
  eventDate: new Date('2026-11-14T00:00:00Z'),
  timezone: 'America/Sao_Paulo',
  blocked: false,
  deletionScheduled: false,
};
const brt = (iso: string) => new Date(`${iso}-03:00`);
const IN_WINDOW = brt('2026-11-14T17:00:00');
const at = (wedding: Partial<CheckInWedding>, now = IN_WINDOW, support = false) => {
  const { mode, reason } = checkInState({ wedding: { ...published, ...wedding }, now, support });
  return [mode, reason];
};

describe('checkInState', () => {
  it.each([
    ['2026-11-12T23:59:59', 'test', 'before_window'],
    ['2026-11-13T00:00:00', 'live', null],
    ['2026-11-15T11:59:59', 'live', null],
    ['2026-11-15T12:00:00', 'test', 'after_window'],
  ])('RN02 - em %s: %s', (now, mode, reason) => {
    expect(at({}, brt(now))).toEqual([mode, reason]);
  });

  it.each([
    ['published', 'live', null],
    ['post_event', 'live', null],
    ['grace', 'live', null],
    ['draft', 'test', 'draft'],
    ['awaiting_couple', 'test', 'draft'],
    ['expired', 'test', 'expired'],
  ])('RN02 e RN03 - com o site %s, na janela: %s', (status, mode, reason) => {
    expect(at({ status })).toEqual([mode, reason]);
  });

  it('RN02 - sem data é o modo de teste', () => {
    expect(at({ eventDate: null })).toEqual(['test', 'no_date']);
  });

  it('RN02 - o fuso nulo vale o de São Paulo', () => {
    expect(at({ timezone: null }, brt('2026-11-13T00:00:00'))).toEqual(['live', null]);
    expect(at({ timezone: null }, brt('2026-11-12T23:59:59'))).toEqual(['test', 'before_window']);
  });

  it.each([
    [{ blocked: true }, 'blocked'],
    [{ deletionScheduled: true }, 'deletion_scheduled'],
  ])('RN12 - %j: só leitura, mesmo fora da janela', (wedding, reason) => {
    expect(at(wedding)).toEqual(['read_only', reason]);
    expect(at(wedding, brt('2026-11-01T10:00:00'))).toEqual(['read_only', reason]);
  });

  it('RN12 - no Ver como o casal é só leitura', () => {
    expect(at({ blocked: true }, IN_WINDOW, true)).toEqual(['read_only', 'support']);
  });

  it('RN16 - a janela segue a data nova', () => {
    const moved = { eventDate: new Date('2026-11-21T00:00:00Z') };
    expect(at(moved, IN_WINDOW)).toEqual(['test', 'before_window']);
    expect(at(moved, brt('2026-11-22T11:59:00'))).toEqual(['live', null]);
  });
});

describe('searchPattern (RN08)', () => {
  it('trata %, _ e \\ digitados como texto', () => {
    expect(searchPattern('a%b_c\\')).toBe('%a\\%b\\_c\\\\%');
  });
});
