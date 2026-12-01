import { amountInReais } from './amount-in-reais';

describe('O valor em reais no texto (Voz)', () => {
  it.each([
    [100, 'R$ 1'],
    [50_000, 'R$ 500'],
    [15_005, 'R$ 150,05'],
    [15_050, 'R$ 150,50'],
    [2_000_000, 'R$ 20.000'],
  ])('%i centavos: os centavos só quando houver, e o espaço não quebra', (amountCents, text) => {
    expect(amountInReais({ amountCents })).toBe(text);
  });
});
