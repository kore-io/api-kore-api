import { groupCommissionParts, isLatePart, type CommissionPart } from './commission-parts';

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
      isLatePart({ part: part(1, overrides), now });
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
