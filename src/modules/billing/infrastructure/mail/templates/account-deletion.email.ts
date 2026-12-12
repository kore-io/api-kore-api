import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import {
  renderEmailHtml,
  SUPPORT_LINE,
  type EmailBlock,
} from '@/modules/access/infrastructure/mail/templates/email-layout';
import type {
  AccountDeletionAccessEndedNotice,
  AccountDeletionContactMovedNotice,
  AccountDeletionCompletedNotice,
  AccountDeletionEveNotice,
  AccountDeletionOtherOwnerNotice,
  AccountDeletionRequestedNotice,
  OrganizationOwnerChangedNotice,
} from '@/modules/billing/application/ports/account-deletion-mailer.port';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import { formatDay, formatShortDay } from './billing.email';

/** Os e-mails do pedido de exclusão da conta (Conta RN09; Voz & Microcopy). */

const paragraph = (text: string): EmailBlock => ({ kind: 'paragraph', text });
const FOOTER =
  'Você recebeu este e-mail porque o pedido de exclusão de uma conta do Kore envolve você.';

const PRIVACY_LINE = 'Dúvidas sobre seus dados? Escreva para privacidade@kore.com.br.';
const OWN_ACCOUNT_FOOTER =
  'Você recebeu este e-mail porque a exclusão da sua conta no Kore foi pedida.';

/**
 * "18 de dez." na frase; o ano só quando é outro (Voz, Números). O "ano atual" é o de
 * Brasília no relógio injetado: na noite de 31/12 em Brasília o UTC já virou o ano.
 */
export function phraseDay({ day, now }: { day: string; now: Date }): string {
  const year = localDate({ at: now, timezone: DEFAULT_TIMEZONE }).slice(0, 4);
  return day.slice(0, 4) === year ? formatShortDay(day) : formatDay(day);
}

function message({
  to,
  subject,
  preheader,
  blocks,
  footer = FOOTER,
  closing = SUPPORT_LINE,
}: {
  to: string;
  subject: string;
  preheader: string;
  blocks: EmailBlock[];
  footer?: string;
  closing?: string;
}): EmailMessage {
  const text = [
    ...blocks.map((block) =>
      block.kind === 'button' ? `${block.text}: ${block.href ?? ''}` : block.text,
    ),
    closing,
    footer,
  ].join('\n\n');
  return { to, subject, text, html: renderEmailHtml({ preheader, blocks, footer, closing }) };
}

const list = (names: string[]) => names.join(', ');

/** Conta sem nome: "Olá!", e nunca "Olá, ." (decisão 488). */
const greeting = (firstName: string): EmailBlock =>
  paragraph(firstName ? `Olá, ${firstName}.` : 'Olá!');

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
      greeting(notice.firstName),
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
  const requester = notice.requesterFirstName || 'A outra pessoa do casal';
  return message({
    to: notice.to,
    subject: `${requester} pediu para excluir a conta no Kore`,
    preheader: `O acesso sai em ${formatShortDay(notice.accessEndsOn)}.`,
    blocks: [
      greeting(notice.firstName),
      paragraph(`${requester} pediu para excluir a conta no Kore. O acesso sai em ${day}.`),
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

/** A véspera: o acesso sai amanhã, e ainda dá para cancelar (Conta RN19; texto da Pena, F1). */
export function accountDeletionEveEmail({
  notice,
  url,
  now,
}: {
  notice: AccountDeletionEveNotice;
  url: string;
  now: Date;
}): EmailMessage {
  return message({
    to: notice.to,
    subject: 'Amanhã você perde o acesso ao Kore',
    preheader: 'Hoje ainda dá para cancelar a exclusão.',
    footer: OWN_ACCOUNT_FOOTER,
    blocks: [
      greeting(notice.firstName),
      paragraph(
        `Sua conta será excluída, e amanhã, ${phraseDay({ day: notice.accessEndsOn, now })}, você perde o acesso.`,
      ),
      paragraph('Para manter a conta, cancele a exclusão hoje. Só entrar no Kore não cancela.'),
      { kind: 'button', text: 'Cancelar a exclusão', href: url },
      paragraph('Se não foi você, cancele agora e escreva para suporte@kore.com.br.'),
    ],
  });
}

const HOLD_TEXT: Record<AccountDeletionAccessEndedNotice['hold']['kind'], string> = {
  refund_window: 'o prazo para desistir de um pagamento está aberto',
  refund_in_progress: 'há um reembolso em andamento',
  dispute: 'há um pagamento contestado no banco do cartão',
  wedding_blocked: 'um casamento está bloqueado',
  payout_processing: 'há um repasse sendo pago',
};

/** O acesso saiu e a lápide espera a trava (Conta RN11 e RN19; texto da Pena, F2). */
export function accountDeletionAccessEndedEmail({
  notice,
  now,
}: {
  notice: AccountDeletionAccessEndedNotice;
  now: Date;
}): EmailMessage {
  const when = notice.hold.until
    ? `em ${phraseDay({ day: notice.hold.until, now })}`
    : 'quando isso terminar';
  return message({
    to: notice.to,
    subject: 'Seu acesso ao Kore terminou',
    preheader: 'Veja o que ainda falta excluir.',
    footer: OWN_ACCOUNT_FOOTER,
    closing: PRIVACY_LINE,
    blocks: [
      greeting(notice.firstName),
      paragraph('Sua conta não entra mais no Kore.'),
      paragraph(
        `Seus dados ainda não foram excluídos porque ${HOLD_TEXT[notice.hold.kind]}. A exclusão acontece ${when}, e avisamos você.`,
      ),
    ],
  });
}

/** A conta foi excluída (Conta RN19; texto da Pena, F3). */
export function accountDeletionCompletedEmail({
  notice,
}: {
  notice: AccountDeletionCompletedNotice;
}): EmailMessage {
  return message({
    to: notice.to,
    subject: 'Sua conta do Kore foi excluída',
    preheader: 'Veja o que saiu e o que fica guardado.',
    footer: 'Este é o último e-mail sobre esta conta.',
    closing: PRIVACY_LINE,
    blocks: [
      greeting(notice.firstName),
      paragraph('Excluímos sua conta e seus dados pessoais.'),
      paragraph('Guardamos só o que a lei manda, como registros de pagamento, pelo prazo legal.'),
      paragraph('Se quiser voltar, é só criar uma conta nova.'),
    ],
  });
}

/** O e-mail de contato do casamento passou a ser o de quem ficou (Conta RN12; texto da Pena, decisão 488). */
export function accountDeletionContactMovedEmail({
  notice,
}: {
  notice: AccountDeletionContactMovedNotice;
}): EmailMessage {
  return message({
    to: notice.to,
    subject: 'Seu e-mail agora é o contato do casamento',
    preheader: 'A outra pessoa do casal excluiu a conta.',
    footer: 'Você recebeu este e-mail porque faz parte deste casamento no Kore.',
    blocks: [
      greeting(notice.firstName),
      paragraph(
        'A outra pessoa do casal excluiu a conta. Por isso, o e-mail de contato do site agora é o seu e-mail de login.',
      ),
      paragraph(
        'Ele aparece no rodapé do site para quem entra pelo link do convite. Para trocar, abra Site › Editor › Dados básicos.',
      ),
    ],
  });
}

/**
 * Aos membros da assessoria: quem respondia por ela excluiu a conta e indicou outra
 * pessoa (decisão 486(1) e (2): texto sem marca de gênero).
 */
export function organizationOwnerChangedEmail({
  notice,
}: {
  notice: OrganizationOwnerChangedNotice;
}): EmailMessage {
  const successor = notice.role === 'successor';
  // Quem foi indicado pode não ter nome na conta (decisão 490).
  const { successorFirstName, organizationName } = notice;
  return message({
    to: notice.to,
    subject: successor
      ? `Você agora responde pela assessoria ${notice.organizationName} no Kore`
      : successorFirstName
        ? `${successorFirstName} agora responde pela assessoria no Kore`
        : `A assessoria ${organizationName} tem nova pessoa responsável no Kore`,
    preheader: 'Quem respondia por ela excluiu a conta.',
    blocks: [
      greeting(notice.firstName),
      paragraph(
        successor
          ? `Quem respondia pela assessoria ${notice.organizationName} excluiu a conta e indicou você. Agora você responde por ela no Kore.`
          : `Quem respondia pela assessoria ${organizationName} excluiu a conta e indicou ${successorFirstName || 'outra pessoa da equipe para responder por ela'}. Você segue trabalhando normalmente.`,
      ),
      paragraph(PRIVACY_LINE),
    ],
  });
}
