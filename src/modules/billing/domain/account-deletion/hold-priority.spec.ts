import { strongestHold } from './hold-priority';

describe('A trava que segura a lápide da conta (Retenção RN06; Conta RN11)', () => {
  const date = (day: string) => new Date(`${day}T00:00:00Z`);

  it('sem trava, não há o que mostrar', () => {
    expect(strongestHold([])).toBeNull();
  });

  it('a contestação vem antes do reembolso e da janela do Desistir', () => {
    expect(
      strongestHold([
        { kind: 'refund_window', until: date('2027-03-20') },
        { kind: 'dispute', until: null },
        { kind: 'refund_in_progress', until: null },
      ]),
    ).toEqual({ kind: 'dispute', until: null });
  });

  it('com duas janelas, vale a que passa por último', () => {
    expect(
      strongestHold([
        { kind: 'refund_window', until: date('2027-03-20') },
        { kind: 'refund_window', until: date('2027-03-25') },
      ]),
    ).toEqual({ kind: 'refund_window', until: date('2027-03-25') });
  });
});
