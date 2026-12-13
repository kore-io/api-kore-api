import {
  phraseDay,
  accountDeletionAccessEndedEmail,
  accountDeletionCompletedEmail,
  accountDeletionContactMovedEmail,
  accountDeletionEveEmail,
  accountDeletionOtherOwnerEmail,
  accountDeletionRequestedEmail,
  organizationOwnerChangedEmail,
} from './account-deletion.email';

/** Os três e-mails do fim dos 7 dias, com os textos finais da Pena (Conta RN19). */
describe('e-mails do fim dos 7 dias da exclusão da conta (RN19)', () => {
  it('RN19 - a véspera diz o dia, sem o ano quando é o atual, e fecha com o suporte', () => {
    const now = new Date('2026-12-11T15:00:00Z');
    const email = accountDeletionEveEmail({
      notice: { to: 'a@kore.local', firstName: 'Ana', accessEndsOn: '2026-12-18', blocked: false },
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
      notice: { to: 'a@kore.local', firstName: 'Ana', keepsEmailForPayouts: false },
    });
    expect(email.subject).toBe('Sua conta do Kore foi excluída');
    expect(email.text).toContain('Excluímos sua conta e seus dados pessoais.');
    expect(email.text).toContain('Se quiser voltar, é só criar uma conta nova.');
    expect(email.text).toContain('Este é o último e-mail sobre esta conta.');
    expect(email.html).toContain('privacidade@kore.com.br');
  });

  it('524(4) e 526(6) - com parcelas a entrar, o concluído diz que o e-mail fica até o último repasse', () => {
    const { text } = accountDeletionCompletedEmail({
      notice: { to: 'a@kore.local', firstName: 'Ana', keepsEmailForPayouts: true },
    });
    expect(text).toContain(
      'Guardamos seu e-mail até o último repasse das suas comissões, só para avisar você. Os registros de pagamento, com a sua chave Pix, ficam pelo prazo legal.',
    );
    expect(text).toContain('Você ainda recebe um e-mail a cada repasse das suas comissões.');
    expect(text).not.toContain('e seus dados pessoais');
    expect(text).not.toContain('último e-mail sobre esta conta');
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
    const message = accountDeletionContactMovedEmail({
      notice: { to, firstName: 'Marcos', leftOwner: true },
    });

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

  it('Conta RN12 e decisão 496(2) - quem saiu não era do casal: mesmo assunto, outro começo', () => {
    const message = accountDeletionContactMovedEmail({
      notice: { to, firstName: 'Marcos', leftOwner: false },
    });

    expect(message.subject).toBe('Seu e-mail agora é o contato do casamento');
    expect(message.text).toBe(
      [
        'Olá, Marcos.',
        'O e-mail de contato do site era de uma pessoa que excluiu a conta no Kore. Por isso, o contato agora é o seu e-mail de login.',
        'Ele aparece no rodapé do site para quem entra pelo link do convite. Para trocar, abra Site › Editor › Dados básicos.',
        'Dúvidas? Escreva para suporte@kore.com.br.',
        'Você recebeu este e-mail porque faz parte deste casamento no Kore.',
      ].join('\n\n'),
    );
    expect(message.html).toContain('Quem era o contato excluiu a conta no Kore.');
    expect(message.html).not.toContain('A outra pessoa do casal');
  });

  it.each([
    [
      'contato do casamento',
      accountDeletionContactMovedEmail({ notice: { to, firstName: '', leftOwner: true } }),
    ],
    [
      'conta excluída',
      accountDeletionCompletedEmail({ notice: { to, firstName: '', keepsEmailForPayouts: false } }),
    ],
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

const now = new Date('2026-12-11T15:00:00Z');
const url = 'https://app.kore.local/conta';
const SUPPORT = 'Dúvidas? Escreva para suporte@kore.com.br.';
const WITHDRAW =
  'Para desistir, entre no Kore até 18 de dez. e use Cancelar a exclusão. Só entrar não cancela.';
const KEPT_LINE =
  'O que fica, por quanto tempo: os registros que a lei manda guardar, como pagamentos, pelo prazo legal.';

describe('E-mail 7 - pedido de exclusão recebido (Conta RN19; decisões 491(1) e 492)', () => {
  const requested = (
    notice: Partial<Parameters<typeof accountDeletionRequestedEmail>[0]['notice']> = {},
    at = now,
  ) =>
    accountDeletionRequestedEmail({
      notice: {
        requestId: 'r1',
        to,
        firstName: 'Ana',
        accessEndsOn: '2026-12-18',
        openedByAdmin: false,
        blocked: false,
        deletedWeddings: [],
        keptWeddings: [],
        holds: [],
        keepsEmailForPayouts: false,
        ...notice,
      },
      url,
      now: at,
    });

  it('524(4) e 526(6) - com parcelas a entrar, o que fica inclui o e-mail e a chave Pix', () => {
    const blocks = requested({ keepsEmailForPayouts: true }).text.split('\n\n');
    expect(blocks[blocks.indexOf(KEPT_LINE) + 1]).toBe(
      'Seu e-mail, até o último repasse das suas comissões, só para avisar você. Sua chave Pix, no registro dos pagamentos, pelo prazo legal.',
    );
  });

  it('RN19 - sem casamento nem trava: o texto inteiro da Voz', () => {
    const email = requested();

    expect(email.subject).toBe('Recebemos o pedido para excluir sua conta');
    expect(email.html).toContain('>Você tem 7 dias para desistir.<');
    expect(email.text).toBe(
      [
        'Olá, Ana.',
        'Sua conta do Kore será excluída. Você perde o acesso em 18 de dez.',
        'O que sai:',
        'Sua conta, em 18 de dez.',
        KEPT_LINE,
        WITHDRAW,
        `Abrir o Kore: ${url}`,
        'Se não foi você, entre no Kore, cancele a exclusão e escreva para suporte@kore.com.br.',
        SUPPORT,
        'Você recebeu este e-mail porque a exclusão da sua conta no Kore foi pedida.',
      ].join('\n\n'),
    );
  });

  it('RN19 e 492(1) - mais de um casamento, cada um com a sua data, e os que ficam com a outra pessoa', () => {
    const { text } = requested({
      deletedWeddings: [
        { couple: 'Ana e Marcos', deletionDate: '2026-12-18' },
        { couple: 'Bia e Caio', deletionDate: '2026-12-14' },
      ],
      keptWeddings: [{ couple: 'Ana e Davi' }, { couple: 'Ana e Enzo' }],
    });

    expect(text).toContain(
      [
        'O que sai:',
        'O casamento de Ana e Marcos, em 18 de dez.',
        'O casamento de Bia e Caio, em 14 de dez.',
        'Sua conta, em 18 de dez.',
        KEPT_LINE,
        'O casamento de Ana e Davi continua com a outra pessoa.',
        'O casamento de Ana e Enzo continua com a outra pessoa.',
        WITHDRAW,
      ].join('\n\n'),
    );
  });

  it.each([
    ['refund_window', 'o prazo de desistência'],
    ['refund_in_progress', 'o reembolso'],
    ['dispute', 'a contestação'],
    ['wedding_blocked', 'o fim do bloqueio'],
    ['payout_processing', 'o repasse'],
  ] as const)('RN19 - a trava %s, com e sem data', (kind, name) => {
    expect(requested({ holds: [{ kind, until: '2026-12-20' }] }).text).toContain(
      `\n\nParte da exclusão espera ${name}, até 20 de dez.\n\n`,
    );
    expect(requested({ holds: [{ kind, until: null }] }).text).toContain(
      `\n\nParte da exclusão espera ${name}, até terminar.\n\n`,
    );
  });

  it('RN19 - o ano aparece só quando é outro', () => {
    const { text } = requested(
      {
        accessEndsOn: '2027-01-06',
        deletedWeddings: [{ couple: 'Ana e Marcos', deletionDate: '2026-12-31' }],
        holds: [{ kind: 'refund_window', until: '2027-01-07' }],
      },
      new Date('2026-12-30T15:00:00Z'),
    );
    expect(text).toContain('Você perde o acesso em 6 de jan. de 2027.');
    expect(text).toContain('O casamento de Ana e Marcos, em 31 de dez.\n');
    expect(text).toContain('até 7 de jan. de 2027.');
  });

  it('RN18 - aberto pelo Admin: outra abertura e outra linha de segurança', () => {
    const { text } = requested({ openedByAdmin: true });

    expect(text).toContain(
      'Registramos o seu pedido para excluir a conta do Kore. Você perde o acesso em 18 de dez.',
    );
    expect(text).not.toContain('Sua conta do Kore será excluída.');
    expect(text).toContain(WITHDRAW);
    expect(text).toContain(
      `Abrir o Kore: ${url}\n\nSe você não fez esse pedido, escreva agora para privacidade@kore.com.br.`,
    );
    expect(text).not.toContain('Se não foi você');
  });

  it('492(2) - conta bloqueada: desiste por escrito, sem botão', () => {
    const { text, html } = requested({ openedByAdmin: true, blocked: true });

    expect(text).toContain(
      [
        'Para desistir, escreva para privacidade@kore.com.br até 18 de dez.',
        'Se você não fez esse pedido, escreva agora para privacidade@kore.com.br.',
        SUPPORT,
      ].join('\n\n'),
    );
    expect(text).not.toContain('entre no Kore');
    expect(html).not.toContain('<a ');
  });

  it('488 - sem nome, "Olá!"', () => {
    expect(requested({ firstName: '' }).text.startsWith('Olá!\n\n')).toBe(true);
  });
});

describe('E-mail 8 - a véspera da conta bloqueada (decisão 492(2))', () => {
  it('492(2) - desiste por escrito, sem botão, com o mesmo pré-cabeçalho', () => {
    const email = accountDeletionEveEmail({
      notice: { to, firstName: 'Ana', accessEndsOn: '2026-12-12', blocked: true },
      url,
      now,
    });

    expect(email.text).toBe(
      [
        'Olá, Ana.',
        'Sua conta será excluída, e amanhã, 12 de dez., você perde o acesso.',
        'Para desistir, escreva para privacidade@kore.com.br até 12 de dez.',
        'Se você não fez esse pedido, escreva agora para privacidade@kore.com.br.',
        SUPPORT,
        'Você recebeu este e-mail porque a exclusão da sua conta no Kore foi pedida.',
      ].join('\n\n'),
    );
    expect(email.html).toContain('>Hoje ainda dá para cancelar a exclusão.<');
    expect(email.html).not.toContain('<a ');
  });
});

describe('E-mails 11a e 11b - o aviso ao outro dono (decisões 491(2) e 492(1))', () => {
  const FOOTER = 'Você recebeu este e-mail porque faz parte deste casamento no Kore.';
  const otherOwner = (
    notice: Partial<Parameters<typeof accountDeletionOtherOwnerEmail>[0]['notice']>,
    at = now,
  ) =>
    accountDeletionOtherOwnerEmail({
      notice: {
        to,
        firstName: 'Marcos',
        requesterFirstName: 'Ana',
        accessEndsOn: '2026-12-18',
        outcome: 'kept',
        withdrawInWritingBy: null,
        ...notice,
      },
      url,
      now: at,
    });

  it.each([
    [
      'com nome',
      'Ana',
      'Ana',
      'O nome de Ana continua no site até você mudar.',
      'um pedido feito por Ana e ainda não concluído é cancelado.',
    ],
    [
      'sem nome',
      '',
      'A outra pessoa do casal',
      'Os nomes do casal continuam no site até você mudar.',
      'um pedido feito por essa pessoa e ainda não concluído é cancelado.',
    ],
  ])('11a, %s - o casamento fica', (_case, requesterFirstName, who, names, pix) => {
    const email = otherOwner({ requesterFirstName });

    expect(email.subject).toBe(`${who} pediu para excluir a conta`);
    expect(email.html).toContain('>O casamento continua com você.<');
    expect(email.text).toBe(
      [
        'Olá, Marcos.',
        `${who} pediu para excluir a conta no Kore e sai do casamento de vocês em 18 de dez.`,
        `O casamento, o site e a lista continuam com você. ${names}`,
        `Confira também a chave Pix: ${pix}`,
        `Abrir o Kore: ${url}`,
        SUPPORT,
        FOOTER,
      ].join('\n\n'),
    );
  });

  it.each([
    ['com nome', 'Ana', 'Ana'],
    ['sem nome', '', 'A outra pessoa do casal'],
  ])('11b, %s - o segundo pedido leva o casamento', (_case, requesterFirstName, who) => {
    const email = otherOwner({ requesterFirstName, outcome: 'deleted' });

    expect(email.subject).toBe('Agora o casamento também será excluído');
    expect(email.html).toContain('>As duas pessoas do casal pediram a exclusão.<');
    expect(email.text).toBe(
      [
        'Olá, Marcos.',
        `${who} também pediu para excluir a conta. Com isso, o casamento de vocês será excluído em 18 de dez., e o site saiu do ar.`,
        'Se você cancelar a sua exclusão, o casamento continua.',
        `Abrir o Kore: ${url}`,
        SUPPORT,
        FOOTER,
      ].join('\n\n'),
    );
  });

  it('495 - 11b a quem está com a conta bloqueada: desiste por escrito, até o fim do próprio acesso, sem botão', () => {
    const { text, html } = otherOwner({ outcome: 'deleted', withdrawInWritingBy: '2026-12-15' });

    expect(text).toBe(
      [
        'Olá, Marcos.',
        'Ana também pediu para excluir a conta. Com isso, o casamento de vocês será excluído em 18 de dez., e o site saiu do ar.',
        'Para desistir da sua exclusão e manter o casamento, escreva para privacidade@kore.com.br até 15 de dez.',
        SUPPORT,
        FOOTER,
      ].join('\n\n'),
    );
    expect(html).not.toContain('<a ');
  });

  it.each([
    ['com nome', 'Ana', 'Ana'],
    ['sem nome', '', 'A outra pessoa do casal'],
  ])('492(1), %s - o casal já tinha posto o casamento em exclusão', (_case, name, who) => {
    const email = otherOwner({ requesterFirstName: name, outcome: 'already_leaving' });

    expect(email.subject).toBe(`${who} pediu para excluir a conta`);
    expect(email.html).toContain('>O acesso sai em 18 de dez.<');
    expect(email.text).toBe(
      [
        'Olá, Marcos.',
        `${who} pediu para excluir a conta no Kore. O acesso sai em 18 de dez.`,
        `Abrir o Kore: ${url}`,
        SUPPORT,
        FOOTER,
      ].join('\n\n'),
    );
  });

  it.each(['kept', 'deleted', 'already_leaving'] as const)(
    '%s - o ano aparece só quando é outro, e sem nome é "Olá!"',
    (outcome) => {
      const { text } = otherOwner(
        { outcome, firstName: '', accessEndsOn: '2027-01-06' },
        new Date('2026-12-30T15:00:00Z'),
      );
      expect(text).toContain('em 6 de jan. de 2027');
      expect(text.startsWith('Olá!\n\n')).toBe(true);
    },
  );
});

const PRIVACY = 'Dúvidas sobre seus dados? Escreva para privacidade@kore.com.br.';
const OWN_FOOTER = 'Você recebeu este e-mail porque a exclusão da sua conta no Kore foi pedida.';

/** Letra por letra com a Voz & Microcopy (Conta, E-mails 8 a 10, 15 e 16). */
describe('E-mails 8, 9, 10, 15 e 16: o texto inteiro da Voz (Conta RN12, RN19 e RN22)', () => {
  const ended = (hold: Parameters<typeof accountDeletionAccessEndedEmail>[0]['notice']['hold']) =>
    accountDeletionAccessEndedEmail({ notice: { to, firstName: 'Ana', hold }, now });
  const organization = (role: 'successor' | 'member', successorFirstName = 'Juliana') =>
    organizationOwnerChangedEmail({
      notice: {
        to,
        firstName: 'Marta',
        role,
        organizationName: 'Prado Assessoria',
        successorFirstName,
      },
    });
  const ORGANIZATION_FOOTER =
    'Você recebeu este e-mail porque o pedido de exclusão de uma conta do Kore envolve você.';

  it.each([
    {
      email: '8 - véspera',
      message: accountDeletionEveEmail({
        notice: { to, firstName: 'Ana', accessEndsOn: '2026-12-12', blocked: false },
        url,
        now,
      }),
      subject: 'Amanhã você perde o acesso ao Kore',
      preheader: 'Hoje ainda dá para cancelar a exclusão.',
      text: [
        'Olá, Ana.',
        'Sua conta será excluída, e amanhã, 12 de dez., você perde o acesso.',
        'Para manter a conta, cancele a exclusão hoje. Só entrar no Kore não cancela.',
        `Cancelar a exclusão: ${url}`,
        'Se não foi você, cancele agora e escreva para suporte@kore.com.br.',
        SUPPORT,
        OWN_FOOTER,
      ],
    },
    {
      email: '9 - acesso encerrado',
      message: ended({ kind: 'refund_window', until: '2026-12-20' }),
      subject: 'Seu acesso ao Kore terminou',
      preheader: 'Veja o que ainda falta excluir.',
      text: [
        'Olá, Ana.',
        'Sua conta não entra mais no Kore.',
        'Seus dados ainda não foram excluídos porque o prazo para desistir de um pagamento está aberto. A exclusão acontece em 20 de dez., e avisamos você.',
        PRIVACY,
        OWN_FOOTER,
      ],
    },
    {
      email: '10 - concluído',
      message: accountDeletionCompletedEmail({
        notice: { to, firstName: 'Ana', keepsEmailForPayouts: false },
      }),
      subject: 'Sua conta do Kore foi excluída',
      preheader: 'Veja o que saiu e o que fica guardado.',
      text: [
        'Olá, Ana.',
        'Excluímos sua conta e seus dados pessoais.',
        'Guardamos só o que a lei manda, como registros de pagamento, pelo prazo legal.',
        'Se quiser voltar, é só criar uma conta nova.',
        PRIVACY,
        'Este é o último e-mail sobre esta conta.',
      ],
    },
    {
      email: '15 - a quem foi indicado',
      message: organization('successor'),
      subject: 'Você agora responde pela assessoria Prado Assessoria no Kore',
      preheader: 'Quem respondia por ela excluiu a conta.',
      text: [
        'Olá, Marta.',
        'Quem respondia pela assessoria Prado Assessoria excluiu a conta e indicou você. Agora você responde por ela no Kore.',
        PRIVACY,
        ORGANIZATION_FOOTER,
      ],
    },
    {
      email: '15 - à equipe',
      message: organization('member'),
      subject: 'Juliana agora responde pela assessoria no Kore',
      preheader: 'Quem respondia por ela excluiu a conta.',
      text: [
        'Olá, Marta.',
        'Quem respondia pela assessoria Prado Assessoria excluiu a conta e indicou Juliana. Você segue trabalhando normalmente.',
        PRIVACY,
        ORGANIZATION_FOOTER,
      ],
    },
    {
      email: '15 - à equipe, sem nome (490(2))',
      message: organization('member', ''),
      subject: 'A assessoria Prado Assessoria tem nova pessoa responsável no Kore',
      preheader: 'Quem respondia por ela excluiu a conta.',
      text: [
        'Olá, Marta.',
        'Quem respondia pela assessoria Prado Assessoria excluiu a conta e indicou outra pessoa da equipe para responder por ela. Você segue trabalhando normalmente.',
        PRIVACY,
        ORGANIZATION_FOOTER,
      ],
    },
  ])('e-mail $email', ({ message, subject, preheader, text }) => {
    expect(message.subject).toBe(subject);
    expect(message.html).toContain(`>${preheader}</span>`);
    expect(message.text).toBe(text.join('\n\n'));
  });

  it.each([
    ['refund_window', 'o prazo para desistir de um pagamento está aberto'],
    ['refund_in_progress', 'há um reembolso em andamento'],
    ['dispute', 'há um pagamento contestado no banco do cartão'],
    ['wedding_blocked', 'um casamento está bloqueado'],
    ['payout_processing', 'há um repasse sendo pago'],
  ] as const)('e-mail 9 - a trava %s, sem data', (kind, reason) => {
    expect(ended({ kind, until: null }).text).toContain(
      `\n\nSeus dados ainda não foram excluídos porque ${reason}. A exclusão acontece quando isso terminar, e avisamos você.\n\n`,
    );
  });

  it.each([
    [true, 'A outra pessoa do casal excluiu a conta.'],
    [false, 'Quem era o contato excluiu a conta no Kore.'],
  ])('e-mail 16 - o pré-cabeçalho, com quem saiu do casal: %s', (leftOwner, preheader) => {
    const message = accountDeletionContactMovedEmail({ notice: { to, firstName: '', leftOwner } });
    expect(message.html).toContain(`>${preheader}</span>`);
  });
});
