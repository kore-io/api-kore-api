import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import {
  renderEmailHtml,
  SUPPORT_LINE,
  type EmailBlock,
} from '@/modules/access/infrastructure/mail/templates/email-layout';
import type {
  AccountDeletionAccessEndedNotice,
  AccountDeletionCompletedNotice,
  AccountDeletionEveNotice,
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

/** A véspera: o acesso sai amanhã, e ainda dá para cancelar (Conta RN19; texto da Pena). */
export function accountDeletionEveEmail({
  notice,
  url,
}: {
  notice: AccountDeletionEveNotice;
  url: string;
}): EmailMessage {
  const day = formatDay(notice.accessEndsOn);
  return message({
    to: notice.to,
    subject: 'Amanhã o acesso à sua conta no Kore será encerrado',
    preheader: 'Ainda dá para cancelar a exclusão.',
    blocks: [
      paragraph(`Olá, ${notice.firstName}.`),
      paragraph(`O acesso à sua conta sai em ${day}. Depois disso, não dá mais para voltar.`),
      paragraph('Se mudou de ideia, cancele a exclusão agora. Entrar de novo não cancela.'),
      { kind: 'button', text: 'Cancelar a exclusão', href: url },
      paragraph('Se não foi você, cancele agora e escreva para suporte@kore.com.br.'),
    ],
  });
}

const HOLD_TEXT: Record<AccountDeletionAccessEndedNotice['hold']['kind'], string> = {
  refund_window:
    'o prazo de 7 dias para desistir de um pagamento (o casal ainda pode pedir o dinheiro de volta)',
  refund_in_progress: 'um reembolso em andamento',
  dispute: 'um pagamento em contestação',
  wedding_blocked: 'um casamento bloqueado',
  payout_processing: 'um repasse em processamento',
};

/** O acesso saiu e a lápide espera a trava (Conta RN11 e RN19; texto da Pena). */
export function accountDeletionAccessEndedEmail({
  notice,
}: {
  notice: AccountDeletionAccessEndedNotice;
}): EmailMessage {
  const until = notice.hold.until ? ` Isso vai até ${formatDay(notice.hold.until)}.` : '';
  return message({
    to: notice.to,
    subject: 'O acesso à sua conta no Kore foi encerrado',
    preheader: 'O restante é apagado quando a espera acabar.',
    blocks: [
      paragraph(`Olá, ${notice.firstName}.`),
      paragraph('O acesso à sua conta foi encerrado, como você pediu.'),
      paragraph(
        `Seu nome e o seu e-mail só são apagados quando acabar ${HOLD_TEXT[notice.hold.kind]}.${until} Avisamos de novo quando a exclusão terminar.`,
      ),
      paragraph('Os registros de pagamento ficam guardados pelo prazo da lei.'),
    ],
  });
}

/** A conta foi excluída (Conta RN19; texto da Pena). */
export function accountDeletionCompletedEmail({
  notice,
}: {
  notice: AccountDeletionCompletedNotice;
}): EmailMessage {
  return message({
    to: notice.to,
    subject: 'Sua conta no Kore foi excluída',
    preheader: 'Seu nome e seu e-mail foram apagados.',
    blocks: [
      paragraph(`Olá, ${notice.firstName}.`),
      paragraph('Sua conta foi excluída. Seu nome, seu e-mail e o acesso foram apagados.'),
      paragraph(
        'Ficam guardados só os registros que a lei manda guardar, como os de pagamento. Para falar sobre os seus dados, escreva para privacidade@kore.com.br.',
      ),
    ],
  });
}
