import { giftSectionState } from './gift-section';

describe('Quando a seção Presentes aparece (Presentes no site RN01 e RN02)', () => {
  it.each([
    ['desligada, com chave e presentes', false, true, 2, null],
    ['desligada e sem chave', false, false, 0, null],
    ['sem chave e sem presente: o aviso vem antes', true, false, 0, 'no_key'],
    ['sem chave, com presentes', true, false, 3, 'no_key'],
    ['com chave e lista vazia: some', true, true, 0, null],
    ['com chave e presentes', true, true, 1, 'available'],
  ] as const)('RN02 - %s', (_, enabled, hasKey, count, expected) => {
    expect(giftSectionState({ enabled, hasKey, items: Array.from({ length: count }) })).toBe(
      expected,
    );
  });
});
