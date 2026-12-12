import { holdsByKind, strongestHold } from './hold-priority';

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

  it('RN19 - para o e-mail do pedido, uma trava por tipo, na ordem, com a data mais distante', () => {
    expect(
      holdsByKind([
        { kind: 'payout_processing', until: null },
        { kind: 'refund_window', until: date('2027-03-25') },
        { kind: 'refund_window', until: date('2027-03-20') },
        { kind: 'wedding_blocked', until: null },
        { kind: 'wedding_blocked', until: null },
      ]),
    ).toEqual([
      { kind: 'wedding_blocked', until: null },
      { kind: 'refund_window', until: date('2027-03-25') },
      { kind: 'payout_processing', until: null },
    ]);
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
