import type { PixKeyNotice } from '@/modules/gifts/application/ports/pix-key-emails.port';
import { pixKeyEmail } from './pix-key.email';

const common = { to: 'ana@kore.local', firstName: 'Ana', weddingTimezone: 'America/Sao_Paulo' };
const key = { keyMasked: 'ana***@gmail.com', holderName: 'Ana Beatriz Moreira' };
const holder = { holderName: 'Ana Beatriz Moreira', city: 'Campinas' };
const confirmUrl = 'http://app/chave-pix/confirmar#w=w&t=c';
const cancelUrl = 'http://app/cancelar-troca-pix#t=x';
const screenUrl = 'http://app/app/presentes/chave-pix';
const requesterName = 'Ana';
const FOOTER = 'Você recebeu este e-mail porque';

const NOTICES: [PixKeyNotice, string, string, string][] = [
  [
    { ...common, ...key, email: 'first_confirm', confirmUrl },
    'Confirme a chave Pix dos presentes',
    'O link vale por 30 minutos.',
    `${FOOTER} o cadastro de uma chave Pix foi pedido no casamento de vocês no Kore.`,
  ],
  [
    { ...common, ...key, email: 'first_requested', requesterName, cancelUrl },
    'Pedido de cadastro da chave Pix',
    'Dá para cancelar sem entrar no Kore.',
    `${FOOTER} o cadastro de uma chave Pix foi pedido no casamento de vocês no Kore.`,
  ],
  [
    { ...common, ...key, email: 'first_confirmed', requesterName, screenUrl },
    'A chave Pix dos presentes foi cadastrada',
    'Ela já vale.',
    `${FOOTER} o cadastro de uma chave Pix foi pedido no casamento de vocês no Kore.`,
  ],
  [
    { ...common, ...key, email: 'change_confirm', confirmUrl, cancelUrl },
    'Confirme a troca da chave Pix',
    'O link vale por 30 minutos.',
    `${FOOTER} a troca da chave Pix dos presentes foi pedida no Kore.`,
  ],
  [
    { ...common, ...key, email: 'change_requested', requesterName, cancelUrl },
    'Pedido de troca da chave Pix',
    'Dá para cancelar sem entrar no Kore.',
    `${FOOTER} a troca da chave Pix dos presentes foi pedida no Kore.`,
  ],
  [
    {
      ...common,
      ...key,
      email: 'change_confirmed',
      activeFrom: new Date('2026-09-29T17:00:00Z'),
      cancelUrl,
    },
    'Troca da chave Pix confirmada',
    'Dá para cancelar antes de a nova chave valer.',
    `${FOOTER} a troca da chave Pix dos presentes foi pedida no Kore.`,
  ],
  [
    { ...common, ...holder, email: 'holder_confirm', confirmUrl },
    'Confirme a mudança na chave Pix',
    'O link vale por 30 minutos.',
    `${FOOTER} a mudança do nome ou da cidade da chave Pix foi pedida no Kore.`,
  ],
  [
    { ...common, ...holder, email: 'holder_requested', requesterName, screenUrl },
    'Pedido de mudança na chave Pix',
    'A mudança ainda precisa ser confirmada.',
    `${FOOTER} a mudança do nome ou da cidade da chave Pix foi pedida no Kore.`,
  ],
  [
    { ...common, ...holder, email: 'holder_changed', screenUrl },
    'Nome ou cidade da chave Pix mudou',
    'A mudança já vale.',
    `${FOOTER} a mudança do nome ou da cidade da chave Pix foi pedida no Kore.`,
  ],
  [
    { ...common, email: 'change_canceled', screenUrl },
    'Troca da chave Pix cancelada',
    'A chave atual continua valendo.',
    `${FOOTER} a troca da chave Pix dos presentes foi cancelada no Kore.`,
  ],
  [
    { ...common, email: 'registration_canceled', screenUrl },
    'Cadastro da chave Pix cancelado',
    'A chave do pedido não vai para o site.',
    `${FOOTER} o cadastro de uma chave Pix foi cancelado no casamento de vocês no Kore.`,
  ],
  [
    { ...common, email: 'holder_canceled', screenUrl },
    'Mudança na chave Pix cancelada',
    'O nome e a cidade atuais continuam.',
    `${FOOTER} a mudança do nome ou da cidade da chave Pix foi cancelada no Kore.`,
  ],
];

describe('Os e-mails da chave Pix do casal (RN10 e RN14; decisões 380 e 383)', () => {
  it.each(NOTICES)(
    'RN14 - %#: saudação, assunto e pré-cabeçalho sem chave nem titular, suporte e rodapé',
    (notice, subject, preheader, footer) => {
      const message = pixKeyEmail({ notice });

      expect(message.to).toBe('ana@kore.local');
      expect(message.subject).toBe(subject);
      expect(message.html).toContain(`>${preheader}</span>`);
      expect(message.text.startsWith('Olá, Ana.\n\n')).toBe(true);
      expect(message.text.endsWith(`Dúvidas? Escreva para suporte@kore.com.br.\n\n${footer}`)).toBe(
        true,
      );
      for (const secret of ['ana***', 'Ana Beatriz']) {
        expect(message.subject).not.toContain(secret);
        expect(preheader).not.toContain(secret);
      }
    },
  );

  it('RN14 - sem nome, "Olá!"; a data no fuso do casamento e o Cancelar como link', () => {
    const message = pixKeyEmail({
      notice: {
        ...common,
        ...key,
        firstName: null,
        weddingTimezone: 'America/Manaus',
        email: 'change_confirmed',
        activeFrom: new Date('2026-09-29T17:00:00Z'),
        cancelUrl,
      },
    });
    expect(message.text.startsWith('Olá!\n\n')).toBe(true);
    expect(message.text).toContain(
      'A nova chave Pix ana***@gmail.com, no nome de Ana Beatriz Moreira, vale a partir de 29 de set. às 13h. Até lá, o site usa a atual.',
    );
    const confirm = pixKeyEmail({
      notice: { ...common, ...key, email: 'change_confirm', confirmUrl, cancelUrl },
    });
    expect(confirm.text).toContain(`Confirmar a troca: ${confirmUrl}`);
    expect(confirm.text).toContain(`Cancelar a troca: ${cancelUrl}`);
    expect(confirm.html).toContain('href="http://app/cancelar-troca-pix#t=x"');
  });

  const REASONS = {
    blocked: 'O site de vocês foi bloqueado.',
    deletion_scheduled: 'A exclusão do casamento foi agendada.',
    requester_removed: 'Quem fez o pedido não está mais no casamento no Kore.',
    access_email_changed: 'O suporte trocou o e-mail de acesso de uma das pessoas do casal.',
    own_email_changed: 'Uma das pessoas do casal trocou o e-mail de acesso.',
  } as const;
  const RESULTS = [
    [
      'change',
      'Troca da chave Pix cancelada',
      'Por isso, a troca da chave Pix foi cancelada. A chave atual continua valendo.',
    ],
    [
      'first',
      'Cadastro da chave Pix cancelado',
      'Por isso, o cadastro da chave Pix foi cancelado.',
    ],
    [
      'holder',
      'Mudança na chave Pix cancelada',
      'Por isso, a mudança foi cancelada. O nome e a cidade atuais continuam.',
    ],
  ] as const;

  it.each(RESULTS)(
    'RN11 e RN14 - e-mail 7 do pedido %s: o assunto, o motivo em palavras e o que a queda desfez',
    (kind, subject, result) => {
      for (const [reason, words] of Object.entries(REASONS)) {
        const message = pixKeyEmail({
          notice: {
            ...common,
            email: 'system_canceled',
            kind,
            reason: reason as keyof typeof REASONS,
            screenUrl,
          },
        });
        expect(message.subject).toBe(subject);
        expect(message.html).toContain('>Veja o motivo neste e-mail.</span>');
        expect(message.text).toContain(`${words}\n\n${result}`);
        expect(message.text).toContain(`Ver a chave Pix: ${screenUrl}`);
        expect(message.text).toContain(
          'Se tiver dúvidas sobre o motivo, escreva para suporte@kore.com.br.',
        );
        expect(
          message.text.endsWith(
            `${FOOTER} um pedido sobre a chave Pix dos presentes foi cancelado no Kore.`,
          ),
        ).toBe(true);
      }
    },
  );

  it('RN11 (Agradecimento) - e-mail do texto com chave Pix: assunto, seções, botão e a linha de segurança, sem o texto', () => {
    const message = pixKeyEmail({
      notice: {
        ...common,
        email: 'pix_like_text',
        actorName: 'Juliana',
        sections: ['Agradecimento', 'Nossa história'],
        siteUrl: 'http://site/ana-e-marcos',
      },
    });
    expect(message.subject).toBe('Confira um texto do site de vocês');
    expect(message.html).toContain('>Ele parece ter uma chave Pix.</span>');
    expect(message.text).toContain(
      'Juliana salvou no site um texto que parece ter uma chave Pix, em: Agradecimento, Nossa história.',
    );
    expect(message.text).toContain('Ver o site: http://site/ana-e-marcos');
    expect(message.text).toContain(
      'Se vocês não combinaram isso, apaguem o texto e escrevam para suporte@kore.com.br.',
    );
    expect(message.text.endsWith(`${FOOTER} faz parte deste casamento no Kore.`)).toBe(true);
  });

  it('RN11 (Agradecimento) - sem endereço do site não há botão', () => {
    const message = pixKeyEmail({
      notice: {
        ...common,
        email: 'pix_like_text',
        actorName: null,
        sections: ['Agradecimento'],
        siteUrl: null,
      },
    });
    expect(message.text).toContain('Alguém do casamento salvou no site');
    expect(message.text).not.toContain('Ver o site');
  });
});

/** Letra por letra com a Voz & Microcopy (Conta, E-mails 5, 6 e 14). */
describe('E-mails da chave Pix e do texto com chave, na Conta: o texto inteiro da Voz (Conta RN04)', () => {
  const SUPPORT = 'Dúvidas? Escreva para suporte@kore.com.br.';
  const activeFrom = new Date('2026-12-18T17:00:00Z');
  const cases: {
    email: string;
    notice: PixKeyNotice;
    subject: string;
    preheader: string;
    text: string[];
  }[] = [
    {
      email: '5 - chave cancelada pela troca do e-mail',
      notice: {
        ...common,
        email: 'system_canceled',
        kind: 'change',
        reason: 'own_email_changed',
        screenUrl,
      },
      subject: 'Troca da chave Pix cancelada',
      preheader: 'Veja o motivo neste e-mail.',
      text: [
        'Olá, Ana.',
        'Uma das pessoas do casal trocou o e-mail de acesso.',
        'Por isso, a troca da chave Pix foi cancelada. A chave atual continua valendo.',
        `Ver a chave Pix: ${screenUrl}`,
        'Se tiver dúvidas sobre o motivo, escreva para suporte@kore.com.br.',
        SUPPORT,
        `${FOOTER} um pedido sobre a chave Pix dos presentes foi cancelado no Kore.`,
      ],
    },
    {
      email: '6 - primeira chave que só vale depois',
      notice: { ...common, ...key, email: 'first_confirmed', requesterName, screenUrl, activeFrom },
      subject: 'A chave Pix dos presentes foi cadastrada',
      preheader: 'Ela ainda não vale.',
      text: [
        'Olá, Ana.',
        'Ana cadastrou a chave Pix ana***@gmail.com, no nome de Ana Beatriz Moreira. Como um e-mail de acesso foi trocado há pouco, ela vale a partir de 18 de dez. às 14h.',
        `Ver a chave Pix: ${screenUrl}`,
        'Se vocês não combinaram isso, escreva agora para suporte@kore.com.br.',
        SUPPORT,
        `${FOOTER} o cadastro de uma chave Pix foi pedido no casamento de vocês no Kore.`,
      ],
    },
    {
      email: '6 - troca que só vale depois',
      notice: {
        ...common,
        ...key,
        email: 'change_confirmed',
        activeFrom,
        afterEmailChange: true,
        cancelUrl,
      },
      subject: 'Troca da chave Pix confirmada',
      preheader: 'Dá para cancelar antes de a nova chave valer.',
      text: [
        'Olá, Ana.',
        'A nova chave Pix ana***@gmail.com, no nome de Ana Beatriz Moreira, vale a partir de 18 de dez. às 14h, porque um e-mail de acesso foi trocado há pouco. Até lá, o site usa a atual.',
        `Cancelar a troca: ${cancelUrl}`,
        'Se vocês não combinaram isso, escreva agora para suporte@kore.com.br.',
        SUPPORT,
        `${FOOTER} a troca da chave Pix dos presentes foi pedida no Kore.`,
      ],
    },
    {
      email: '14 - texto com chave Pix salvo',
      notice: {
        ...common,
        email: 'pix_like_text',
        actorName: 'Juliana',
        sections: ['Agradecimento', 'Pergunta de música'],
        siteUrl: 'http://site/ana-e-marcos',
      },
      subject: 'Confira um texto do site de vocês',
      preheader: 'Ele parece ter uma chave Pix.',
      text: [
        'Olá, Ana.',
        'Juliana salvou no site um texto que parece ter uma chave Pix, em: Agradecimento, Pergunta de música.',
        'Quem abrir o site vai ver. Confiram se a chave é de vocês.',
        'Ver o site: http://site/ana-e-marcos',
        'Se vocês não combinaram isso, apaguem o texto e escrevam para suporte@kore.com.br.',
        SUPPORT,
        `${FOOTER} faz parte deste casamento no Kore.`,
      ],
    },
    {
      email: '14 - a cópia ao e-mail antigo',
      notice: {
        ...common,
        firstName: null,
        email: 'pix_like_text',
        toOldEmail: true,
      },
      subject: 'Confira um texto do site de vocês',
      preheader: 'Ele parece ter uma chave Pix.',
      text: [
        'Olá!',
        'O site de um casamento ligado a este endereço recebeu um texto que parece ter uma chave Pix. Se você não reconhece, cancele a troca de e-mail pelo aviso que enviamos antes ou escreva para suporte@kore.com.br.',
        SUPPORT,
        `${FOOTER} este era o endereço da sua conta no Kore.`,
      ],
    },
  ];

  it.each(cases)('e-mail $email', ({ notice, subject, preheader, text }) => {
    const message = pixKeyEmail({ notice });
    expect(message.subject).toBe(subject);
    expect(message.html).toContain(`>${preheader}</span>`);
    expect(message.text).toBe(text.join('\n\n'));
  });
});
