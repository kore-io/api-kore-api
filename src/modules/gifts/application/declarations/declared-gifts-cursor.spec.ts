import { DeclarationCursorInvalidError } from '@/modules/gifts/domain/gifts.errors';
import { decodeCursor, encodeCursor } from './list-declared-gifts.use-case';

const row = {
  createdAt: new Date('2026-09-27T22:00:00.123Z'),
  id: '01923b6e-0000-7000-8000-00000000abcd',
};
const base64 = (text: string) => Buffer.from(text).toString('base64url');

describe('O cursor dos informados (Presentes informados RN06)', () => {
  it('RN06 - leva a hora, com os milissegundos, e o id do último aviso', () => {
    expect(decodeCursor({ cursor: encodeCursor(row) })).toEqual(row);
  });

  it.each([
    ['vazio', ''],
    ['cortado', encodeCursor(row).slice(0, 10)],
    ['sem o id', base64(row.createdAt.toISOString())],
    ['com a hora que não é hora', base64(`ontem|${row.id}`)],
    ['com o id que não é UUID', base64(`${row.createdAt.toISOString()}|1`)],
  ])('RN06 - o %s é recusado', (_, cursor) => {
    expect(() => decodeCursor({ cursor })).toThrow(DeclarationCursorInvalidError);
  });
});
