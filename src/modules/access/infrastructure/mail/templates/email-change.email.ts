import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import { formatDayAndHour } from '@/shared/kernel/time/day-and-hour';
import { DEFAULT_TIMEZONE } from '@/shared/kernel/time/local-date';
import { renderEmailHtml, SUPPORT_LINE, type EmailBlock } from './email-layout';

/** Os e-mails da troca do próprio e-mail (Voz & Microcopy, Conta, e-mails 1 a 4). */

const paragraph = (text: string): EmailBlock => ({ kind: 'paragraph', text });
const greeting = (name: string | null): EmailBlock => {
  const first = name?.trim().split(/\s+/)[0];
  return paragraph(first ? `Olá, ${first}.` : 'Olá!');
};

function message({
  to,
  subject,
  preheader,
  blocks,
  footer,
}: {
  to: string;
  subject: string;
  preheader: string;
  blocks: EmailBlock[];
  footer: string;
}): EmailMessage {
  const text = [
    ...blocks.map((block) => (block.href ? `${block.text}: ${block.href}` : block.text)),
    SUPPORT_LINE,
    footer,
  ].join('\n\n');
  return { to, subject, text, html: renderEmailHtml({ preheader, blocks, footer }) };
}

export function emailChangeCodeEmail({ to, code }: { to: string; code: string }): EmailMessage {
  return message({
    to,
    subject: 'Seu código para trocar o e-mail no Kore',
    preheader: 'Ele vale por 15 minutos.',
    blocks: [
      paragraph('Olá!'),
      paragraph('Use este código para confirmar seu e-mail novo:'),
      { kind: 'highlight', text: `${code.slice(0, 3)} ${code.slice(3)}` },
      paragraph('Ele vale por 15 minutos. Até você confirmar, nada muda.'),
    ],
    footer:
      'Você recebeu este e-mail porque alguém pediu para usar este endereço numa conta do Kore. Se não foi você, ignore.',
  });
}

export function emailAddressInUseEmail({ to }: { to: string }): EmailMessage {
  return message({
    to,
    subject: 'Alguém tentou usar seu e-mail no Kore',
    preheader: 'Sua conta não mudou.',
    blocks: [
      paragraph('Olá!'),
      paragraph(
        'Alguém pediu para usar este endereço em outra conta do Kore. Como ele já está em uso, nada mudou.',
      ),
      paragraph('Você não precisa fazer nada.'),
    ],
    footer: 'Você recebeu este e-mail porque este endereço tem uma conta no Kore.',
  });
}

export function emailChangedNoticeEmail({
  to,
  name,
  newEmailMasked,
  cancelUrl,
  cancelExpiresAt,
}: {
  to: string;
  name: string | null;
  newEmailMasked: string;
  cancelUrl: string;
  cancelExpiresAt: Date;
}): EmailMessage {
  const until = formatDayAndHour({ at: cancelExpiresAt, timezone: DEFAULT_TIMEZONE });
  return message({
    to,
    subject: 'O e-mail da sua conta no Kore foi trocado',
    preheader: 'Você tem 7 dias para cancelar.',
    blocks: [
      greeting(name),
      paragraph(`Sua conta do Kore agora usa ${newEmailMasked}.`),
      paragraph('Se foi você, não precisa fazer nada.'),
      paragraph(`Se não foi, cancele a troca até ${until}. A conta volta para este endereço.`),
      { kind: 'button', text: 'Cancelar a troca', href: cancelUrl },
      paragraph('Se não foi você, cancele agora e escreva para suporte@kore.com.br.'),
    ],
    footer: 'Você recebeu este e-mail porque este era o endereço da sua conta no Kore.',
  });
}

export function invitationRevokedByEmailChangeEmail({
  to,
  inviterName,
  invitedEmail,
  appUrl,
}: {
  to: string;
  inviterName: string | null;
  invitedEmail: string;
  appUrl: string;
}): EmailMessage {
  return message({
    to,
    subject: 'Um convite que você enviou foi cancelado',
    preheader: 'Convide de novo com o e-mail certo.',
    blocks: [
      greeting(inviterName),
      paragraph(
        `O convite que você enviou para ${invitedEmail} foi cancelado, porque a conta que usava esse endereço trocou de e-mail.`,
      ),
      paragraph('Confirme o e-mail novo com a pessoa e convide de novo.'),
      { kind: 'button', text: 'Abrir o Kore', href: appUrl },
    ],
    footer: 'Você recebeu este e-mail porque enviou um convite no Kore.',
  });
}

/** O link da exportação dos dados da conta (Conta RN21; texto provisório, Pena revisa). */
export function dataExportLinkEmail({
  to,
  name,
  url,
  expiresAt,
}: {
  to: string;
  name: string | null;
  url: string;
  expiresAt: Date;
}): EmailMessage {
  const until = formatDayAndHour({ at: expiresAt, timezone: DEFAULT_TIMEZONE });
  return message({
    to,
    subject: 'Seus dados do Kore estão prontos',
    preheader: 'O link vale por 24 horas.',
    blocks: [
      greeting(name),
      paragraph('Você pediu uma cópia dos dados da sua conta no Kore.'),
      { kind: 'button', text: 'Baixar meus dados', href: url },
      paragraph(`O link vale até ${until} e só abre com o seu login.`),
      paragraph('Se não foi você, ignore este e-mail e escreva para suporte@kore.com.br.'),
    ],
    footer: 'Você recebeu este e-mail porque alguém pediu os dados desta conta no Kore.',
  });
}
