import { installmentsToRecord, lateInstallments } from './payment-installments';

const at = (day: string) => new Date(`${day}T15:00:00Z`);
const now = at('2026-10-20');

describe('As parcelas do pagamento (decisões 521(2) e 524(6))', () => {
  const card = { method: 'card' as const, installments: 3, paidAt: at('2026-08-10') };

  it('Pix confirmado: a parcela única entrou com o pagamento', () => {
    const record = (status: string, paidAt: Date | null) =>
      installmentsToRecord({
        payment: { method: 'pix', installments: 1, paidAt },
        charge: { status, installments: [] },
        now,
      });
    expect(record('confirmed', null)).toEqual([{ number: 1, expectedAt: now, receivedAt: now }]);
    expect(record('confirmed', at('2026-08-10'))).toEqual([
      { number: 1, expectedAt: at('2026-08-10'), receivedAt: at('2026-08-10') },
    ]);
  });

  it.each(['pending', 'under_review', 'canceled', 'refunded', 'unknown'])(
    'Pix %s: nada entrou',
    (status) => {
      expect(
        installmentsToRecord({
          payment: { method: 'pix', installments: 1, paidAt: null },
          charge: { status, installments: [] },
          now,
        }),
      ).toEqual([]);
    },
  );

  it('Cartão: vale o gateway; a data futura é previsão, e a parcela fora do plano não entra', () => {
    const received = { number: 1, expectedAt: at('2026-09-11'), receivedAt: at('2026-09-11') };
    expect(
      installmentsToRecord({
        payment: card,
        charge: {
          status: 'confirmed',
          installments: [
            received,
            { number: 2, expectedAt: at('2026-10-21'), receivedAt: at('2026-10-21') },
            { number: 4, expectedAt: at('2026-12-01'), receivedAt: null },
            { number: 0, expectedAt: at('2026-12-01'), receivedAt: null },
          ],
        },
        now,
      }),
    ).toEqual([received, { number: 2, expectedAt: at('2026-10-21'), receivedAt: null }]);
  });

  it('Cartão confirmado sem notícia das parcelas: nada entrou', () => {
    expect(
      installmentsToRecord({
        payment: card,
        charge: { status: 'confirmed', installments: [] },
        now,
      }),
    ).toEqual([]);
  });

  it('Atrasada: só depois de 5 dias da previsão, e nunca a recebida', () => {
    expect(
      lateInstallments({
        installments: [
          { number: 3, expectedAt: at('2026-10-14'), receivedAt: null },
          { number: 2, expectedAt: at('2026-10-15'), receivedAt: null },
          { number: 1, expectedAt: at('2026-09-01'), receivedAt: at('2026-09-01') },
          { number: 4, expectedAt: at('2026-10-01'), receivedAt: null },
        ],
        now,
      }).map(({ number }) => number),
    ).toEqual([3, 4]);
  });
});
