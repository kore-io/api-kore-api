import {
  dataExportLinkEmail,
  emailAddressInUseEmail,
  emailChangeCodeEmail,
  emailChangedNoticeEmail,
  invitationRevokedByEmailChangeEmail,
} from './email-change.email';

const to = 'ana@kore.local';
const SUPPORT = 'Dúvidas? Escreva para suporte@kore.com.br.';

const changed = (name: string | null) =>
  emailChangedNoticeEmail({
    to,
    name,
    newEmailMasked: 'ana***@novo.com',
    cancelUrl: 'http://app/cancelar-troca-email#t=x',
    cancelExpiresAt: new Date('2026-12-18T17:00:00Z'),
  });
const revoked = (inviterName: string | null) =>
  invitationRevokedByEmailChangeEmail({
    to,
    inviterName,
    invitedEmail: 'marcos@kore.local',
    appUrl: 'http://app',
  });
const exported = (name: string | null) =>
  dataExportLinkEmail({ to, name, url: 'http://app/conta/exportar#t=x' });

/** Letra por letra com a Voz & Microcopy (Conta, E-mails 1 a 4 e 13). */
describe('E-mails da troca do e-mail e da exportação (Conta RN02 a RN06 e RN21)', () => {
  it.each([
    {
      email: '1 - código no e-mail novo',
      message: emailChangeCodeEmail({ to, code: '123456' }),
      subject: 'Seu código para trocar o e-mail no Kore',
      preheader: 'Ele vale por 15 minutos.',
      text: [
        'Olá!',
        'Use este código para confirmar seu e-mail novo:',
        '123 456',
        'Ele vale por 15 minutos. Até você confirmar, nada muda.',
        SUPPORT,
        'Você recebeu este e-mail porque alguém pediu para usar este endereço numa conta do Kore. Se não foi você, ignore.',
      ],
    },
    {
      email: '2 - endereço que já tem conta',
      message: emailAddressInUseEmail({ to }),
      subject: 'Alguém tentou usar seu e-mail no Kore',
      preheader: 'Sua conta não mudou.',
      text: [
        'Olá!',
        'Alguém pediu para usar este endereço em outra conta do Kore. Como ele já está em uso, nada mudou.',
        'Você não precisa fazer nada.',
        SUPPORT,
        'Você recebeu este e-mail porque este endereço tem uma conta no Kore.',
      ],
    },
    {
      email: '3 - aviso ao e-mail antigo, com Cancelar',
      message: changed('Ana Beatriz'),
      subject: 'O e-mail da sua conta no Kore foi trocado',
      preheader: 'Você tem 7 dias para cancelar.',
      text: [
        'Olá, Ana.',
        'Sua conta do Kore agora usa ana***@novo.com.',
        'Se foi você, não precisa fazer nada.',
        'Se não foi, cancele a troca até 18 de dez. às 14h. A conta volta para este endereço.',
        'Cancelar a troca: http://app/cancelar-troca-email#t=x',
        'Se não foi você, cancele agora e escreva para suporte@kore.com.br.',
        SUPPORT,
        'Você recebeu este e-mail porque este era o endereço da sua conta no Kore.',
      ],
    },
    {
      email: '4 - convite revogado, a quem convidou',
      message: revoked('Ana Beatriz'),
      subject: 'Um convite que você enviou foi cancelado',
      preheader: 'Convide de novo com o e-mail certo.',
      text: [
        'Olá, Ana.',
        'O convite que você enviou para marcos@kore.local foi cancelado, porque a conta que usava esse endereço trocou de e-mail.',
        'Confirme o e-mail novo com a pessoa e convide de novo.',
        'Abrir o Kore: http://app',
        SUPPORT,
        'Você recebeu este e-mail porque enviou um convite no Kore.',
      ],
    },
    {
      email: '13 - link da exportação',
      message: exported('Ana Beatriz'),
      subject: 'Seus dados do Kore estão prontos',
      preheader: 'O link vale por 24 horas.',
      text: [
        'Olá, Ana.',
        'Use o botão para baixar seus dados. Ele vale por 24 horas, e você precisa entrar na sua conta.',
        'Baixar meus dados: http://app/conta/exportar#t=x',
        'Se não foi você, não use o botão e escreva para privacidade@kore.com.br.',
        SUPPORT,
        'Você recebeu este e-mail porque os dados da sua conta no Kore foram pedidos.',
      ],
    },
  ])('e-mail $email: o texto inteiro da Voz', ({ message, subject, preheader, text }) => {
    expect(message.to).toBe(to);
    expect(message.subject).toBe(subject);
    expect(message.html).toContain(`>${preheader}</span>`);
    expect(message.text).toBe(text.join('\n\n'));
  });

  it.each([
    ['3', changed(null)],
    ['4', revoked(null)],
    ['13', exported(null)],
  ])('decisão 488 - e-mail %s sem nome na conta: "Olá!"', (_email, message) => {
    expect(message.text.startsWith('Olá!\n\n')).toBe(true);
  });
});
