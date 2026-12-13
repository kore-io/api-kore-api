import { previousDay, reconciliationMonthDays } from './reconciliation-days';

const all = Array.from({ length: 28 }, (_, index) => index + 1);

describe('reconciliationMonthDays (Publicar e pagar RN11; decisão 515(2))', () => {
  it.each([
    ['2026-12-12', '2026-12-13', [13]],
    [null, '2026-12-13', [13]],
    // A mesma rodada de novo, no mesmo dia.
    ['2026-12-13', '2026-12-13', [13]],
    // Os dias 29 a 31 não têm pagamento próprio.
    ['2026-12-30', '2026-12-31', []],
    // Dois dias sem rodada, passando pela virada de um mês curto.
    ['2027-02-26', '2027-03-01', [1, 27, 28]],
    ['2026-01-01', '2026-12-13', all],
  ])('última completa %s, hoje %s: %j', (completedDay, today, expected) => {
    expect(reconciliationMonthDays({ completedDay, today })).toEqual(expected);
  });

  it('515(2) - um ano de rodadas passa 12 vezes por cada dia', () => {
    const seen = new Map<number, number>();
    for (let at = Date.UTC(2027, 0, 1); at < Date.UTC(2028, 0, 1); at += 86_400_000) {
      const today = new Date(at).toISOString().slice(0, 10);
      for (const day of reconciliationMonthDays({ completedDay: previousDay(today), today }))
        seen.set(day, (seen.get(day) ?? 0) + 1);
    }
    expect([...seen.keys()].sort((a, b) => a - b)).toEqual(all);
    expect(new Set(seen.values())).toEqual(new Set([12]));
  });
});
