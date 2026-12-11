import {
  accountDeletionAccessEndedEmail,
  accountDeletionCompletedEmail,
  accountDeletionEveEmail,
} from './account-deletion.email';

/** Os três e-mails do fim dos 7 dias, com os textos finais da Pena (Conta RN19). */
describe('e-mails do fim dos 7 dias da exclusão da conta (RN19)', () => {
  it('RN19 - a véspera diz o dia, sem o ano quando é o atual, e fecha com o suporte', () => {
    const year = new Date().getUTCFullYear();
    const email = accountDeletionEveEmail({
      notice: { to: 'a@kore.local', firstName: 'Ana', accessEndsOn: `${year}-12-18` },
      url: 'https://app/conta',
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
    });
    expect(withDate.subject).toBe('Seu acesso ao Kore terminou');
    expect(withDate.text).toContain('o prazo para desistir de um pagamento está aberto');
    expect(withDate.text).toContain('acontece em 18 de dez. de 2020, e avisamos você.');
    expect(withDate.text).toContain('privacidade@kore.com.br');
    expect(withDate.text).not.toContain('suporte@kore.com.br');
    const open = accountDeletionAccessEndedEmail({
      notice: { ...base, hold: { kind: 'dispute', until: null } },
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
});
