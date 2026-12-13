import { crossedPayoutMinimum, firstReleasedParts } from './commission-notices';

describe('Os dois avisos da liberação (decisão 524(5))', () => {
  const part = (paymentId: string, installmentNumber: number) => ({
    id: `${paymentId}-${installmentNumber}`,
    paymentId,
    installmentNumber,
  });

  it('avisa a menor parte da rodada, e nenhuma do pagamento que já teve parte liberada', () => {
    expect(
      firstReleasedParts({
        released: [part('a', 3), part('a', 2), part('b', 4), part('c', 1)],
        alreadyReleasedPaymentIds: new Set(['b']),
      }).map(({ id }) => id),
    ).toEqual(['a-2', 'c-1']);
  });

  it.each([
    ['chegou exatamente ao mínimo', 5000, 1, true],
    ['passou do mínimo', 6000, 2000, true],
    ['já estava no mínimo', 6000, 1000, false],
    ['ainda abaixo', 4999, 4999, false],
    ['saiu do negativo e passou', 5100, 9000, true],
  ])('%s', (_, balanceCents, releasedCents, crossed) => {
    expect(crossedPayoutMinimum({ balanceCents, releasedCents, minimumCents: 5000 })).toBe(crossed);
  });
});
