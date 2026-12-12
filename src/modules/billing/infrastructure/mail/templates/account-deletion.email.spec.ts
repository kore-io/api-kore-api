import {
  phraseDay,
  accountDeletionAccessEndedEmail,
  accountDeletionCompletedEmail,
  accountDeletionEveEmail,
} from './account-deletion.email';

/** Os três e-mails do fim dos 7 dias, com os textos finais da Pena (Conta RN19). */
describe('e-mails do fim dos 7 dias da exclusão da conta (RN19)', () => {
  it('RN19 - a véspera diz o dia, sem o ano quando é o atual, e fecha com o suporte', () => {
    const now = new Date('2026-12-11T15:00:00Z');
    const email = accountDeletionEveEmail({
      notice: { to: 'a@kore.local', firstName: 'Ana', accessEndsOn: '2026-12-18' },
      url: 'https://app/conta',
      now,
    });
    expect(email.subject).toBe('Amanhã você perde o acesso ao Kore');
    expect(email.text).toContain('amanhã, 18 de dez., você perde o acesso.');
    expect(email.text).toContain('suporte@kore.com.br');
    expect(email.text).toContain('a exclusão da sua conta no Kore foi pedida');
  });

  it('RN19 - a trava, com e sem data, e o fecho da privacidade', () => {
    const base = { to: 'a@kore.local', firstName: 'Ana' };
    const withDate = accountDeletionAccessEndedEmail({
      notice: { ...base, hold: { kind: 'refund_window', until: '2020-12-18' } },
      now: new Date('2026-12-11T15:00:00Z'),
    });
    expect(withDate.subject).toBe('Seu acesso ao Kore terminou');
    expect(withDate.text).toContain('o prazo para desistir de um pagamento está aberto');
    expect(withDate.text).toContain('acontece em 18 de dez. de 2020, e avisamos você.');
    expect(withDate.text).toContain('privacidade@kore.com.br');
    expect(withDate.text).not.toContain('suporte@kore.com.br');
    const open = accountDeletionAccessEndedEmail({
      notice: { ...base, hold: { kind: 'dispute', until: null } },
      now: new Date('2026-12-11T15:00:00Z'),
    });
    expect(open.text).toContain('há um pagamento contestado no banco do cartão');
    expect(open.text).toContain('acontece quando isso terminar, e avisamos você.');
  });

  it('RN19 - o concluído é o último e-mail da conta', () => {
    const email = accountDeletionCompletedEmail({
      notice: { to: 'a@kore.local', firstName: 'Ana' },
    });
    expect(email.subject).toBe('Sua conta do Kore foi excluída');
    expect(email.text).toContain('Excluímos sua conta e seus dados pessoais.');
    expect(email.text).toContain('Se quiser voltar, é só criar uma conta nova.');
    expect(email.text).toContain('Este é o último e-mail sobre esta conta.');
    expect(email.html).toContain('privacidade@kore.com.br');
  });

  it('RN19 - o ano da frase é o de Brasília no relógio injetado, não o do UTC', () => {
    // 02h do dia 1/1 em UTC ainda é 23h do dia 31/12 em Brasília.
    const newYearUtc = new Date('2027-01-01T02:00:00Z');
    expect(phraseDay({ day: '2026-12-31', now: newYearUtc })).toBe('31 de dez.');
    expect(phraseDay({ day: '2027-01-07', now: newYearUtc })).toBe('7 de jan. de 2027');
    // Depois da meia-noite de Brasília, o ano vira.
    const nextDay = new Date('2027-01-01T03:30:00Z');
    expect(phraseDay({ day: '2027-01-07', now: nextDay })).toBe('7 de jan.');
    expect(phraseDay({ day: '2026-12-31', now: nextDay })).toBe('31 de dez. de 2026');
  });
});
