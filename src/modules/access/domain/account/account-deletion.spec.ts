import { accessEndsAt, accountDeletionEndsOn, emailConfirmationMatches } from './account-deletion';

describe('Excluir a conta: as datas e o e-mail digitado (Conta RN08 e RN09)', () => {
  it('RN09 - o fim do acesso é hoje em Brasília mais 7 dias, com o dia de Brasília e não o do UTC', () => {
    // 01:00 UTC de 11/12 ainda é 22:00 de 10/12 em Brasília.
    expect(accountDeletionEndsOn({ now: new Date('2026-12-11T01:00:00Z') })).toBe('2026-12-17');
    expect(accountDeletionEndsOn({ now: new Date('2026-12-11T03:00:00Z') })).toBe('2026-12-18');
    expect(accountDeletionEndsOn({ now: new Date('2027-03-11T14:00:00Z') })).toBe('2027-03-18');
    // A virada do mês e do ano.
    expect(accountDeletionEndsOn({ now: new Date('2026-12-28T15:00:00Z') })).toBe('2027-01-04');
  });

  it('S5 - o accessEndsAt é 00:00 de Brasília do dia do fim, em qualquer TZ do servidor', () => {
    expect(accessEndsAt({ endsOn: '2027-03-18' }).toISOString()).toBe('2027-03-18T03:00:00.000Z');
    expect(accessEndsAt({ endsOn: new Date('2027-03-18T00:00:00Z') }).toISOString()).toBe(
      '2027-03-18T03:00:00.000Z',
    );
    expect(() => accessEndsAt({ endsOn: '18/03/2027' })).toThrow();
  });

  it('RN08 - o e-mail digitado vale sem diferenciar maiúsculas nem espaços nas pontas', () => {
    expect(emailConfirmationMatches({ typed: ' Ana@Kore.Local ', email: 'ana@kore.local' })).toBe(
      true,
    );
    expect(emailConfirmationMatches({ typed: 'ana@kore.com', email: 'ana@kore.local' })).toBe(
      false,
    );
    expect(emailConfirmationMatches({ typed: '', email: 'ana@kore.local' })).toBe(false);
  });
});
