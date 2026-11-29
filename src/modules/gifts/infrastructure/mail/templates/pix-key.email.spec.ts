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
});
