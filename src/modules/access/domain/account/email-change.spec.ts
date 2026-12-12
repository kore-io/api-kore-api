import { cancelableUntil, nextOwnEmailChangeAt } from './email-change';

const now = new Date('2027-03-10T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const DAY = 24 * 60 * 60_000;

describe('RN01: 1 troca a cada 7 dias', () => {
  it.each([
    ['nunca trocou', null, null],
    ['há 3 dias', ago(3 * DAY), new Date('2027-03-14T12:00:00Z')],
    ['há 7 dias menos 1 ms', ago(7 * DAY - 1), new Date(now.getTime() + 1)],
    ['há 7 dias exatos', ago(7 * DAY), null],
  ])('%s', (_, lastChangedAt, expected) => {
    expect(nextOwnEmailChangeAt({ lastChangedAt, now })).toEqual(expected);
  });
});

describe('RN03: o Cancelar vale 7 dias, uma vez', () => {
  const later = new Date(now.getTime() + 1);

  it.each([
    ['sem troca', null, null],
    ['dentro do prazo', { cancelExpiresAt: later, canceledAt: null }, later],
    ['no instante do vencimento', { cancelExpiresAt: now, canceledAt: null }, null],
    ['já usado', { cancelExpiresAt: later, canceledAt: now }, null],
  ])('%s', (_, change, expected) => {
    expect(cancelableUntil({ change, now })).toEqual(expected);
  });
});
