import {
  checkInState,
  decodeListCursor,
  encodeListCursor,
  searchPattern,
  type CheckInListKey,
  type CheckInWedding,
} from './check-in';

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

describe('o cursor das listas (RN10)', () => {
  const guestId = '01890000-0000-7000-8000-000000000001';
  const partyId = '01890000-0000-7000-8000-000000000002';
  const at = new Date('2026-11-14T20:10:00.123Z');
  const keys: CheckInListKey[] = [
    { kind: 'arrived', checkedInAt: at, guestId },
    { kind: 'missing', partyKey: 'familia "moreira" | 1', partyId, joinedAt: at, guestId },
  ];

  it.each(keys)('vai e volta ($kind)', (key) => {
    expect(decodeListCursor({ cursor: encodeListCursor(key), kind: key.kind })).toEqual(key);
  });

  const raw = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  it.each([
    ['lixo', 'abc'],
    ['da outra lista', encodeListCursor(keys[1])],
    ['sem os campos', raw(['arrived'])],
    ['com data torta', raw(['arrived', 'ontem', guestId])],
    [
      'com data antes do que o banco aceita',
      raw(['arrived', '-271821-04-20T00:00:00.000Z', guestId]),
    ],
    ['com ano negativo', raw(['arrived', '-004714-01-01T00:00:00.000Z', guestId])],
    ['com o ano zero', raw(['arrived', '0000-01-01T00:00:00.000Z', guestId])],
    ['com ano de seis dígitos', raw(['arrived', '+275760-09-13T00:00:00.000Z', guestId])],
    ['com data que a API não grava', raw(['arrived', '1', guestId])],
    ['com id torto', raw(['arrived', at.toISOString(), '1'])],
    ['com número', raw(['arrived', 1, 2])],
    ['que não é lista', raw({ kind: 'arrived' })],
  ])('recusa o cursor %s', (_, cursor) => {
    expect(decodeListCursor({ cursor, kind: 'arrived' })).toBeNull();
  });
});
