import {
  endDateSoonEmail,
  formatDay,
  formatPrice,
  graceEmail,
  paymentConfirmedEmail,
  siteExpiredEmail,
  pixExpiredEmail,
  pixReturnedEmail,
  refundCompletedEmail,
} from './billing.email';

describe('E-mail de pagamento confirmado (Publicar e pagar RN13; textos da Pena)', () => {
  const email = paymentConfirmedEmail({
    notice: {
      to: 'ana@kore.local',
      firstName: 'Ana',
      endDate: '2027-02-14',
      partnerNames: ['Ana', 'Marcos'],
    },
    url: 'http://localhost:5173/app/cobranca',
  });

  it('RN13 - assunto, pré-cabeçalho e corpo da Pena', () => {
    expect(email.subject).toBe('Pagamento confirmado. O site está no ar');
    expect(email.html).toContain('Ele fica no ar até 14 de fev. de 2027.');
    expect(email.text).toContain('Olá, Ana.');
    expect(email.text).toContain(
      'O pagamento foi confirmado e o site de vocês já está no ar até 14 de fev. de 2027.',
    );
    expect(email.text).toContain('Agora vocês podem enviar os convites.');
    expect(email.text).toContain('Ver pagamentos: http://localhost:5173/app/cobranca');
    expect(email.text).toContain(
      'Vocês podem desistir em até 7 dias depois de pagar, em Pagamentos.',
    );
    expect(email.text).toContain('Dúvidas? Escreva para suporte@kore.com.br.');
  });

  it('D23 - o e-mail não leva valor', () => {
    expect(email.text).not.toMatch(/R\$/);
    expect(email.html).not.toMatch(/R\$/);
  });

  it('formatDay - o dia, sem o fuso mudar a data', () => {
    expect(formatDay('2027-02-14')).toBe('14 de fev. de 2027');
  });
});

describe('E-mail do Pix vencido (Publicar e pagar RN11 e RN13; textos da Pena)', () => {
  const email = pixExpiredEmail({
    notice: { to: 'ana@kore.local', partnerNames: ['Ana', 'Marcos'] },
    url: 'http://localhost:5173/app/cobranca',
  });

  it('RN13 - assunto, pré-cabeçalho, corpo e botão da Pena, sem valor', () => {
    expect(email.subject).toBe('O código Pix venceu');
    expect(email.html).toContain('O site continua em rascunho.');
    expect(email.text).toContain(
      'O código Pix para publicar o site venceu antes do pagamento. Gerem um novo para publicar.',
    );
    expect(email.text).toContain('Gerar novo Pix: http://localhost:5173/app/cobranca');
    expect(email.text).toContain('Dúvidas? Escreva para suporte@kore.com.br.');
    expect(email.text).not.toMatch(/R\$/);
  });
});

describe('E-mail do Pix devolvido (decisões 513 e 516(1) e (3); textos da Pena)', () => {
  it.each([
    [
      'publication',
      'O site continua em rascunho.',
      'O banco devolveu o Pix da publicação do site. O valor volta para a conta de quem pagou. Gerem um novo para publicar.',
    ],
    [
      'extension',
      'A data de saída do ar não mudou.',
      'O banco devolveu o Pix da nova data de saída do ar. O valor volta para a conta de quem pagou. Gerem um novo para mudar a data.',
    ],
  ] as const)('%s: assunto, pré-cabeçalho, corpo e botão, sem valor', (kind, preheader, body) => {
    const email = pixReturnedEmail({
      notice: { to: 'ana@kore.local', firstName: 'Ana', kind, partnerNames: ['Ana', 'Marcos'] },
      url: 'http://localhost:5173/app/cobranca',
    });
    expect(email.subject).toBe('O banco devolveu o Pix');
    expect(email.html).toContain(preheader);
    expect(email.text).toContain('Olá, Ana.');
    expect(email.text).toContain(body);
    expect(email.text).toContain('Gerar novo Pix: http://localhost:5173/app/cobranca');
    expect(email.text).toContain('Dúvidas? Escreva para suporte@kore.com.br.');
    expect(email.text).not.toMatch(/R\$/);
  });
});

describe('E-mail do reembolso concluído (Pagamentos e arrependimento RN07; textos da Pena)', () => {
  const email = refundCompletedEmail({
    notice: { to: 'ana@kore.local', firstName: 'Ana', partnerNames: ['Ana', 'Marcos'] },
    url: 'http://localhost:5173/app/cobranca',
  });

  it('RN07 - assunto, pré-cabeçalho, corpo e botão da Pena, sem valor', () => {
    expect(email.subject).toBe('Reembolso concluído');
    expect(email.html).toContain('O valor foi devolvido pela mesma forma de pagamento.');
    expect(email.text).toContain('Olá, Ana.');
    expect(email.text).toContain(
      'O reembolso foi concluído. O valor foi devolvido pela mesma forma de pagamento: no cartão, ele aparece numa das próximas faturas.',
    );
    expect(email.text).toContain('Ver pagamentos: http://localhost:5173/app/cobranca');
    expect(email.text).toContain('Dúvidas? Escreva para suporte@kore.com.br.');
    expect(email.text).not.toMatch(/R\$/);
  });
});

describe('Os avisos de saída do ar (Data de saída do ar RN03; textos da Pena)', () => {
  const url = 'http://localhost:5173/app/cobranca';
  const exportUrl = 'http://localhost:5173/app/convidados/exportar';
  const partnerNames: [string, string] = ['Ana', 'Marcos'];

  const soon = (daysLeft: number) =>
    endDateSoonEmail({
      notice: {
        to: 'ana@kore.local',
        firstName: 'Ana',
        endDate: '2027-02-14',
        daysLeft,
        monthlyCents: 2900,
        partnerNames,
      },
      url,
    });

  it('RN03 - antes da data: assunto, pré-cabeçalho, corpo com o preço da regra e Adiar a data', () => {
    const email = soon(7);
    expect(email.subject).toBe('O site fica no ar até 14 de fev.');
    expect(email.html).toContain('Adiem a data para mantê-lo no ar.');
    expect(email.text).toContain('Olá, Ana.');
    expect(email.text).toContain(
      'O site de vocês fica no ar até 14 de fev. Depois dessa data, ele fica mais 7 dias no ar e então sai do ar.',
    );
    expect(email.text).toContain('Para manter o site, adiem a data. Cada mês a mais custa R$ 29.');
    expect(email.text).toContain(`Adiar a data: ${url}`);
    // Dos dias 7 a 2, o e-mail diz só a data ("daqui a" é só da central).
    expect(soon(2).subject).toBe('O site fica no ar até 14 de fev.');
    expect(soon(2).text).not.toMatch(/amanhã|daqui a/);
  });

  it('RN03 e decisão 298(2) - com daysLeft = 1, "amanhã, 14 de fev." no assunto e na 1ª frase; o resto igual', () => {
    const email = soon(1);
    const seven = soon(7);
    expect(email.subject).toBe('O site fica no ar até amanhã, 14 de fev.');
    expect(email.text.split('\n\n')).toEqual([
      'Olá, Ana.',
      'O site de vocês fica no ar até amanhã, 14 de fev. Depois dessa data, ele fica mais 7 dias no ar e então sai do ar.',
      ...seven.text.split('\n\n').slice(2),
    ]);
    expect(email.html).toContain('Adiem a data para mantê-lo no ar.');
    expect(email.text).not.toContain('daqui a');
  });

  it('RN03 e decisão 342(1) - 1º e 5º dia: a saudação, o último dia no ar, sem a palavra carência', () => {
    const email = graceEmail({
      notice: { to: 'ana@kore.local', firstName: 'Ana', graceUntil: '2027-02-21', partnerNames },
      url,
    });
    expect(email.subject).toBe('O site sai do ar depois de 21 de fev.');
    expect(email.html).toContain('A data de saída do ar passou.');
    expect(email.text.split('\n\n').slice(0, 3)).toEqual([
      'Olá, Ana.',
      'A data de saída do ar passou, e o site fica no ar só até 21 de fev. Depois, os convidados não conseguem mais abrir o site.',
      `Adiar a data: ${url}`,
    ]);
    expect(email.text.toLowerCase()).not.toContain('carência');
  });

  it('RN03 e decisão 342(1) - expirado (versão A): a saudação, desde quando e até quando renovar, com Renovar', () => {
    const email = siteExpiredEmail({
      notice: {
        to: 'ana@kore.local',
        firstName: 'Ana',
        expiredAt: '2027-02-22',
        renewUntil: '2027-11-14',
        paidAhead: null,
        purgeAt: '2027-08-22',
        partnerNames,
      },
      url,
      exportUrl,
    });
    expect(email.subject).toBe('O site saiu do ar');
    expect(email.html).toContain('Renovem para os convidados voltarem a vê-lo.');
    expect(email.text.split('\n\n').slice(0, 3)).toEqual([
      'Olá, Ana.',
      'O site de vocês saiu do ar em 22 de fev. Os dados continuam guardados, e vocês podem renovar até 14 de nov. de 2027.',
      `Renovar: ${url}`,
    ]);
    expect(email.text).not.toMatch(/R\$/);
  });

  it('RN03, decisões 293(7) e 342(1) - expirado com mês pago à frente (versão B): a saudação, voltar ao ar sem custo, com Voltar ao ar', () => {
    const email = siteExpiredEmail({
      notice: {
        to: 'ana@kore.local',
        firstName: 'Ana',
        expiredAt: '2027-01-18',
        renewUntil: '2027-11-14',
        paidAhead: '2027-02-14',
        purgeAt: '2027-08-14',
        partnerNames,
      },
      url,
      exportUrl,
    });
    expect(email.subject).toBe('O site saiu do ar');
    expect(email.html).toContain('Vocês já pagaram até 14 de fev. Voltem o site ao ar, sem custo.');
    expect(email.text.split('\n\n').slice(0, 3)).toEqual([
      'Olá, Ana.',
      'O site de vocês saiu do ar em 18 de jan., mas vocês já pagaram até 14 de fev. Voltem o site ao ar, sem custo. Os dados continuam guardados.',
      `Voltar ao ar: ${url}`,
    ]);
    expect(email.text).not.toContain('Renov');
    expect(email.text).not.toContain('podem renovar');
    expect(email.text).not.toMatch(/R\$/);
  });

  it('RN03 e decisão 338(2) - expirado sem renovação: saudação, o purgeAt e Exportar os convidados, sem Renovar', () => {
    const email = siteExpiredEmail({
      notice: {
        to: 'ana@kore.local',
        firstName: 'Ana',
        expiredAt: '2027-11-22',
        renewUntil: null,
        paidAhead: null,
        purgeAt: '2028-05-22',
        partnerNames,
      },
      url,
      exportUrl,
    });
    expect(email.subject).toBe('O site saiu do ar e não pode mais ser renovado');
    expect(email.html).toContain('Exportem os convidados antes de os dados serem apagados.');
    expect(email.text.split('\n\n').slice(0, 4)).toEqual([
      'Olá, Ana.',
      'O site de vocês saiu do ar em 22 de nov. Ele chegou ao prazo máximo, 12 meses depois do casamento, e não pode mais ser renovado.',
      'Os convidados, as respostas e o site ficam guardados até 22 de mai. de 2028. Para guardar a lista, exportem os convidados.',
      `Exportar os convidados: ${exportUrl}`,
    ]);
    expect(email.text).not.toContain('Renovar');
    expect(email.text).not.toContain(url);
    expect(email.text).not.toMatch(/R\$/);
  });

  it('RN03 e decisão 338(2) - com mês pago à frente, mesmo sem renovação, fica a versão B (Voltar ao ar)', () => {
    const email = siteExpiredEmail({
      notice: {
        to: 'ana@kore.local',
        firstName: 'Ana',
        expiredAt: '2027-11-22',
        renewUntil: null,
        paidAhead: '2027-12-14',
        purgeAt: '2028-06-14',
        partnerNames,
      },
      url,
      exportUrl,
    });
    expect(email.subject).toBe('O site saiu do ar');
    expect(email.text).toContain(`Voltar ao ar: ${url}`);
    expect(email.text).not.toContain('Exportar');
  });

  it('formatPrice - sem centavos quando redondo', () => {
    expect(formatPrice(2900)).toBe('R$ 29');
    expect(formatPrice(2990)).toBe('R$ 29,90');
  });
});
