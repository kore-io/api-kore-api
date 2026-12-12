import {
  phraseDay,
  accountDeletionAccessEndedEmail,
  accountDeletionCompletedEmail,
  accountDeletionContactMovedEmail,
  accountDeletionEveEmail,
  accountDeletionOtherOwnerEmail,
  organizationOwnerChangedEmail,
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

const to = 'marcos@kore.local';

describe('o contato do casamento e a saudação sem nome (decisão 488)', () => {
  it('Conta RN12 e decisão 488 - o contato do casamento passou a quem ficou', () => {
    const message = accountDeletionContactMovedEmail({ notice: { to, firstName: 'Marcos' } });

    expect(message.subject).toBe('Seu e-mail agora é o contato do casamento');
    expect(message.text).toBe(
      [
        'Olá, Marcos.',
        'A outra pessoa do casal excluiu a conta. Por isso, o e-mail de contato do site agora é o seu e-mail de login.',
        'Ele aparece no rodapé do site para quem entra pelo link do convite. Para trocar, abra Site › Editor › Dados básicos.',
        'Dúvidas? Escreva para suporte@kore.com.br.',
        'Você recebeu este e-mail porque faz parte deste casamento no Kore.',
      ].join('\n\n'),
    );
    expect(message.html).toContain('A outra pessoa do casal excluiu a conta.');
  });

  it.each([
    ['contato do casamento', accountDeletionContactMovedEmail({ notice: { to, firstName: '' } })],
    ['conta excluída', accountDeletionCompletedEmail({ notice: { to, firstName: '' } })],
    [
      'responsável da assessoria',
      organizationOwnerChangedEmail({
        notice: {
          to,
          firstName: '',
          role: 'member',
          organizationName: 'Prado Assessoria',
          successorFirstName: 'Juliana',
        },
      }),
    ],
  ])('decisão 488 - sem nome, "Olá!": %s', (_case, message) => {
    expect(message.text.startsWith('Olá!\n\n')).toBe(true);
    expect(message.text).not.toContain('Olá, ');
  });
});

describe('decisão 490 - e-mails da exclusão quando a pessoa não tem nome na conta', () => {
  const to = 'marcos@exemplo.kore.local';
  const otherOwner = (requesterFirstName: string) =>
    accountDeletionOtherOwnerEmail({
      notice: {
        to,
        firstName: 'Marcos',
        requesterFirstName,
        accessEndsOn: '2026-10-03',
        deletedWeddings: [],
        keptWeddings: [],
      },
      url: 'https://app.kore.local/conta',
    });
  const team = (successorFirstName: string) =>
    organizationOwnerChangedEmail({
      notice: {
        to,
        firstName: 'Marcos',
        role: 'member',
        organizationName: 'Prado Assessoria',
        successorFirstName,
      },
    });

  it.each([
    ['com nome', 'Ana', 'Ana'],
    ['sem nome', '', 'A outra pessoa do casal'],
  ])('ao outro dono, %s', (_case, requester, subject) => {
    const email = otherOwner(requester);

    expect(email.subject).toBe(`${subject} pediu para excluir a conta no Kore`);
    expect(email.text).toContain(`${subject} pediu para excluir a conta no Kore. O acesso sai em `);
    expect(email.html).toContain('O acesso sai em ');
    expect(email.html).not.toContain('dela ou dele');
  });

  it.each([
    [
      'com nome',
      'Juliana',
      'Juliana agora responde pela assessoria no Kore',
      'e indicou Juliana. Você segue trabalhando normalmente.',
    ],
    [
      'sem nome',
      '',
      'A assessoria Prado Assessoria tem nova pessoa responsável no Kore',
      'e indicou outra pessoa da equipe para responder por ela. Você segue trabalhando normalmente.',
    ],
  ])('à equipe da assessoria, %s', (_case, successor, subject, ending) => {
    const email = team(successor);

    expect(email.subject).toBe(subject);
    expect(email.text).toContain(
      `Quem respondia pela assessoria Prado Assessoria excluiu a conta ${ending}`,
    );
  });
});
