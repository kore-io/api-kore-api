import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import {
  renderEmailHtml,
  SUPPORT_LINE,
  type EmailBlock,
} from '@/modules/access/infrastructure/mail/templates/email-layout';
import type {
  AccountDeletionOtherOwnerNotice,
  AccountDeletionRequestedNotice,
} from '@/modules/billing/application/ports/account-deletion-mailer.port';
import { formatDay, formatShortDay } from './billing.email';

/** Os e-mails do pedido de exclusão da conta (Conta RN09; Voz & Microcopy). */

const paragraph = (text: string): EmailBlock => ({ kind: 'paragraph', text });
const FOOTER =
  'Você recebeu este e-mail porque o pedido de exclusão de uma conta do Kore envolve você.';

function message({
  to,
  subject,
  preheader,
  blocks,
}: {
  to: string;
  subject: string;
  preheader: string;
  blocks: EmailBlock[];
}): EmailMessage {
  const text = [
    ...blocks.map((block) =>
      block.kind === 'button' ? `${block.text}: ${block.href ?? ''}` : block.text,
    ),
    SUPPORT_LINE,
    FOOTER,
  ].join('\n\n');
  return { to, subject, text, html: renderEmailHtml({ preheader, blocks, footer: FOOTER }) };
}

const list = (names: string[]) => names.join(', ');

/** À pessoa que pediu: o que sai, quando, e onde desistir. */
export function accountDeletionRequestedEmail({
  notice,
  url,
}: {
  notice: AccountDeletionRequestedNotice;
  url: string;
}): EmailMessage {
  const day = formatDay(notice.accessEndsOn);
  return message({
    to: notice.to,
    subject: 'Sua conta no Kore será excluída em 7 dias',
    preheader: `Até ${formatShortDay(notice.accessEndsOn)}, dá para desistir.`,
    blocks: [
      paragraph(`Olá, ${notice.firstName}.`),
      paragraph(`Recebemos seu pedido para excluir a conta. O acesso sai em ${day}.`),
      ...(notice.deletedWeddings.length
        ? [
            paragraph(
              `O casamento ${list(notice.deletedWeddings)} sai do ar agora e será apagado junto.`,
            ),
          ]
        : []),
      paragraph('Se mudar de ideia, cancele a exclusão até lá. Entrar de novo não cancela.'),
      { kind: 'button', text: 'Cancelar a exclusão', href: url },
      paragraph('Se não foi você, cancele agora e escreva para suporte@kore.com.br.'),
    ],
  });
}

/** Aos outros donos: quem pediu, e o que acontece com o casamento que têm em comum. */
export function accountDeletionOtherOwnerEmail({
  notice,
  url,
}: {
  notice: AccountDeletionOtherOwnerNotice;
  url: string;
}): EmailMessage {
  const day = formatDay(notice.accessEndsOn);
  return message({
    to: notice.to,
    subject: `${notice.requesterFirstName} pediu para excluir a conta no Kore`,
    preheader: `O acesso dela ou dele sai em ${formatShortDay(notice.accessEndsOn)}.`,
    blocks: [
      paragraph(`Olá, ${notice.firstName}.`),
      paragraph(
        `${notice.requesterFirstName} pediu para excluir a conta no Kore. O acesso sai em ${day}.`,
      ),
      ...(notice.deletedWeddings.length
        ? [
            paragraph(
              `Como você também pediu a exclusão, o casamento ${list(notice.deletedWeddings)} agora sai do ar e será apagado junto, em ${day}. Para manter o casamento, cancele a sua exclusão.`,
            ),
          ]
        : []),
      ...(notice.keptWeddings.length
        ? [paragraph(`O casamento ${list(notice.keptWeddings)} continua com você.`)]
        : []),
      ...(notice.deletedWeddings.length
        ? [{ kind: 'button', text: 'Cancelar a exclusão', href: url } satisfies EmailBlock]
        : []),
    ],
  });
}
