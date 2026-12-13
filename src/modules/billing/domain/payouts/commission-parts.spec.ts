import {
  groupCommissionParts,
  latePartCheck,
  partAvailableAt,
  splitCommission,
  type CommissionPart,
} from './commission-parts';

const now = new Date('2026-08-20T12:00:00Z');
const part = (
  installmentNumber: number,
  overrides: Partial<CommissionPart & { paymentId: string }> = {},
) => ({
  id: `c${installmentNumber}`,
  paymentId: 'pay',
  installmentNumber,
  amountCents: 100,
  baseAmountCents: 500,
  status: 'pending' as CommissionPart['status'],
  availableAt: new Date('2026-09-09T12:00:00Z'),
  receivedAt: null as Date | null,
  payoutId: null,
  ...overrides,
});
const group = (...rows: ReturnType<typeof part>[]) => groupCommissionParts({ rows, now });

describe('A comissão de um pagamento, com as partes somadas (decisão 524)', () => {
  it('com uma parte só, a linha é a própria comissão', () => {
    const only = part(1, { receivedAt: now });
    expect(group(only)).toEqual([
      {
        ...only,
        parts: {
          total: 1,
          received: 1,
          pendingCents: 100,
          availableCents: 0,
          inPayoutCents: 0,
          paidCents: 0,
          nextReleaseAt: only.availableAt,
          late: false,
        },
      },
    ]);
  });

  it('soma as partes por estado, fora de ordem, sem misturar os pagamentos', () => {
    const [first, second] = group(
      part(4, { receivedAt: null }),
      part(3, { status: 'available', receivedAt: now }),
      part(1, { status: 'paid', receivedAt: now, payoutId: 'r1' }),
      part(9, { paymentId: 'other', amountCents: 7 }),
      part(2, { status: 'available', receivedAt: now, payoutId: 'r2' }),
    );
    expect(first).toMatchObject({
      id: 'c1',
      status: 'pending',
      amountCents: 400,
      baseAmountCents: 2_000,
      parts: {
        total: 4,
        received: 3,
        pendingCents: 100,
        availableCents: 100,
        inPayoutCents: 100,
        paidCents: 100,
      },
    });
    expect(second).toMatchObject({ paymentId: 'other', amountCents: 7, parts: { total: 1 } });
  });

  it.each([
    [['paid', 'held', 'blocked'], 'held'],
    [['paid', 'blocked'], 'blocked'],
    [['paid', 'reversed'], 'reversed'],
    [['paid', 'available', 'pending'], 'pending'],
    [['paid', 'available'], 'available'],
    [['paid', 'paid'], 'paid'],
  ] as const)('o estado de %j é %s', (statuses, expected) => {
    const [line] = group(...statuses.map((status, index) => part(index + 1, { status })));
    expect(line.status).toBe(expected);
  });

  it('524(6) - atrasada: aguarda, passou do dia e a parcela não entrou', () => {
    const yesterday = new Date('2026-08-19T12:00:00Z');
    const late = (overrides: Parameters<typeof part>[1]) =>
      latePartCheck({ now })(part(1, overrides));
    expect(late({ availableAt: yesterday })).toBe(true);
    // No próprio dia ainda não atrasou, e a recebida só espera a rotina.
    expect(late({ availableAt: new Date('2026-08-20T03:00:00Z') })).toBe(false);
    expect(late({ availableAt: yesterday, receivedAt: yesterday })).toBe(false);
    expect(late({ availableAt: yesterday, status: 'held' })).toBe(false);
    expect(group(part(1, { availableAt: yesterday }))[0].parts).toMatchObject({
      late: true,
      nextReleaseAt: null,
    });
  });
});

describe('Dividir a comissão pelas parcelas (decisão 524(1) e (2))', () => {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

  it.each(Array.from({ length: 12 }, (_, index) => index + 1))(
    'em %ix: as partes fecham a comissão e a base, ao centavo, com a sobra na última',
    (installments) => {
      for (const [amountCents, baseAmountCents] of [
        [6742, 33710],
        [5002, 25010],
        [100, 101],
        [12, 12],
      ]) {
        const parts = splitCommission({ amountCents, baseAmountCents, installments });
        expect(parts).toHaveLength(installments);
        expect(sum(parts.map((part) => part.amountCents))).toBe(amountCents);
        expect(sum(parts.map((part) => part.baseAmountCents))).toBe(baseAmountCents);
        expect(new Set(parts.slice(0, -1).map((part) => part.amountCents)).size).toBeLessThan(2);
        expect(parts.map((part) => part.paymentInstallment)).toEqual(
          parts.map((part) => part.installmentNumber),
        );
      }
    },
  );

  it('com menos centavos que parcelas, menos partes, presas às últimas parcelas', () => {
    const parts = splitCommission({ amountCents: 3, baseAmountCents: 15, installments: 12 });
    expect(
      parts.map((part) => [part.installmentNumber, part.paymentInstallment, part.amountCents]),
    ).toEqual([
      [1, 10, 1],
      [2, 11, 1],
      [3, 12, 1],
    ]);
    expect(parts.every((part) => part.installmentCount === 3)).toBe(true);
  });

  it('libera na entrada ou no prazo mínimo, o que vier depois', () => {
    const day = (value: number) => new Date(Date.UTC(2027, 0, value));
    const at = (expected: number, received: number | null) =>
      partAvailableAt({
        holdUntil: day(30),
        installment: { expectedAt: day(expected), receivedAt: received ? day(received) : null },
      });
    expect(at(32, null)).toEqual(day(32));
    expect(at(10, null)).toEqual(day(30));
    expect(at(32, 12)).toEqual(day(30));
    expect(at(32, 40)).toEqual(day(40));
  });
});
