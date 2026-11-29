import { codeAmount } from './pix-code';

describe('O valor do código Pix (Presentes no site RN06 e RN07)', () => {
  const item = { kind: 'item' as const, amountCents: 45_000 };
  const fund = { kind: 'fund' as const, amountCents: null };

  it.each([undefined, '100', '-1', 'abc'])(
    'RN07 - no item vale o valor do presente, e o pedido %s é ignorado',
    (requested) => {
      expect(codeAmount({ gift: item, requested })).toEqual({ ok: true, amountCents: 45_000 });
    },
  );

  it.each([
    ['100', 100],
    ['15050', 15_050],
    ['2000000', 2_000_000],
  ])('RN06 - na cota, %s centavos valem', (requested, amountCents) => {
    expect(codeAmount({ gift: fund, requested })).toEqual({ ok: true, amountCents });
  });

  it.each([
    [undefined, 'IS_NOT_EMPTY'],
    ['', 'IS_NOT_EMPTY'],
    ['150,50', 'IS_INT'],
    ['150.5', 'IS_INT'],
    ['-100', 'IS_INT'],
    ['1e3', 'IS_INT'],
    ['50', 'MIN'],
    ['99', 'MIN'],
    ['2000001', 'MAX'],
  ])('RN06 - na cota, %s é recusado com %s', (requested, code) => {
    expect(codeAmount({ gift: fund, requested })).toMatchObject({ ok: false, code });
  });
});
