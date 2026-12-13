import { localInstallments } from './local-payment-gateway';

const at = (day: string) => new Date(`${day}T15:00:00Z`);

describe('As parcelas do gateway local (decisão 524(9))', () => {
  const row = {
    method: 'card' as const,
    status: 'confirmed' as const,
    installments: 3,
    charged_cents: 30000,
    confirmed_at: at('2026-08-01'),
    updated_at: at('2026-08-20'),
  };

  it('cada parcela entra sozinha na data prevista, 32 dias depois da anterior', () => {
    expect(localInstallments({ row, marks: [], now: at('2026-10-04') })).toEqual([
      { number: 1, expectedAt: at('2026-09-02'), receivedAt: at('2026-09-02') },
      { number: 2, expectedAt: at('2026-10-04'), receivedAt: at('2026-10-04') },
      { number: 3, expectedAt: at('2026-11-05'), receivedAt: null },
    ]);
  });

  it('a rota dev adianta uma parcela e atrasa outra', () => {
    const received = localInstallments({
      row,
      marks: [
        { number: 1, received_at: null },
        { number: 3, received_at: at('2026-08-02') },
      ],
      now: at('2026-10-04'),
    }).map(({ receivedAt }) => receivedAt);
    expect(received).toEqual([null, at('2026-10-04'), at('2026-08-02')]);
  });

  it('a estornada não recebe mais nada, e o que a rota dev adiantou fica', () => {
    const received = localInstallments({
      row: { ...row, status: 'refunded' },
      marks: [{ number: 1, received_at: at('2026-08-02') }],
      now: at('2026-12-31'),
    }).map(({ receivedAt }) => receivedAt);
    expect(received).toEqual([at('2026-08-02'), null, null]);
  });

  it('no Pix e no cartão ainda não cobrado não há parcelas', () => {
    const now = at('2026-12-31');
    expect(localInstallments({ row: { ...row, method: 'pix' }, marks: [], now })).toEqual([]);
    expect(localInstallments({ row: { ...row, charged_cents: null }, marks: [], now })).toEqual([]);
  });
});
