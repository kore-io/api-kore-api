import { courtesyOptions } from './courtesy';

const target = {
  status: 'published',
  endDate: '2027-02-14',
  eventDate: '2026-11-14',
  timezone: 'America/Sao_Paulo',
  now: new Date('2026-12-03T15:00:00Z'),
};

describe('courtesyOptions (Backoffice - cobrança RN06; decisão 420(7))', () => {
  it('RN06 - as quantidades que cabem até 12 meses depois do casamento, com a nova data de cada uma', () => {
    const courtesy = courtesyOptions(target)!;
    expect(courtesy.maxEndDate).toBe('2027-11-14');
    expect(courtesy.options).toHaveLength(9);
    expect(courtesy.options[0]).toEqual({ months: 1, newEndDate: '2027-03-14' });
    expect(courtesy.options.at(-1)).toEqual({ months: 9, newEndDate: '2027-11-14' });
  });

  it('RN06 (decisão 80) - no expirado conta de hoje, no fuso do casamento', () => {
    const courtesy = courtesyOptions({
      ...target,
      status: 'expired',
      endDate: '2026-11-30',
      now: new Date('2026-12-04T02:00:00Z'),
    })!;
    expect(courtesy.options[0]).toEqual({ months: 1, newEndDate: '2027-01-03' });
  });

  it('RN06 - no limite, nenhuma opção; o limite continua dito', () => {
    expect(courtesyOptions({ ...target, endDate: '2027-11-01' })).toEqual({
      options: [],
      maxEndDate: '2027-11-14',
    });
  });

  it('RN06 - fora dos 4 status, sem data de saída do ar ou sem o casamento datado, nulo', () => {
    for (const over of [
      { status: 'draft' },
      { status: 'purged' },
      { endDate: null },
      { eventDate: null },
      { timezone: null },
    ])
      expect(courtesyOptions({ ...target, ...over })).toBeNull();
  });
});
