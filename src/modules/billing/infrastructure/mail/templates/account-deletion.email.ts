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
import type { AccountDeletionHoldKind } from '@/modules/billing/application/ports/account-deletion-preview.reader.port';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import { formatDay, formatShortDay } from './billing.email';

/** Os e-mails do pedido de exclusão da conta (Conta RN09 e RN19; Voz & Microcopy). */

/** "18 de dez." no fim da frase: o ponto da abreviação já a encerra. */
const oneStop = (text: string) => text.replace(/\.\.(?=\s|$)/g, '.');
const paragraph = (text: string): EmailBlock => ({ kind: 'paragraph', text: oneStop(text) });
const FOOTER =
  'Você recebeu este e-mail porque o pedido de exclusão de uma conta do Kore envolve você.';

const WEDDING_FOOTER = 'Você recebeu este e-mail porque faz parte deste casamento no Kore.';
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

/** Conta sem nome: "Olá!", e nunca "Olá, ." (decisão 488). */
const greeting = (firstName: string): EmailBlock =>
  paragraph(firstName ? `Olá, ${firstName}.` : 'Olá!');

/** Quem está bloqueado não entra para cancelar: desiste por escrito (decisão 492(2)). */
const withdrawByEmail = (day: string): EmailBlock =>
  paragraph(`Para desistir, escreva para privacidade@kore.com.br até ${day}.`);
const NOT_REQUESTED_LINE =
  'Se você não fez esse pedido, escreva agora para privacidade@kore.com.br.';

/** Com parcelas do cartão a entrar, o e-mail fica até o último repasse (524(4); 526(6)). */
const KEPT_FOR_PAYOUTS_LINE =
  'Seu e-mail, até o último repasse das suas comissões, só para avisar você. Sua chave Pix, no registro dos pagamentos, pelo prazo legal.';

/** O nome de cada trava na frase (Voz, E4: os mesmos da fila de Pedidos do titular). */
const HOLD_NAME: Record<AccountDeletionHoldKind, string> = {
  refund_window: 'o prazo de desistência',
  refund_in_progress: 'o reembolso',
  dispute: 'a contestação',
  wedding_blocked: 'o fim do bloqueio',
  payout_processing: 'o repasse',
};

/**
 * À pessoa da conta: a resposta por escrito da RN19, com o que sai, o que fica, por qual
 * trava e até quando (Voz, E-mail 7; decisão 491(1)).
 */
export function accountDeletionRequestedEmail({
  notice,
  url,
  now,
}: {
  notice: AccountDeletionRequestedNotice;
  url: string;
  now: Date;
}): EmailMessage {
  const phrase = (day: string) => phraseDay({ day, now });
  const day = phrase(notice.accessEndsOn);
  const opening = notice.openedByAdmin
    ? 'Registramos o seu pedido para excluir a conta do Kore.'
    : 'Sua conta do Kore será excluída.';
  return message({
    to: notice.to,
    subject: 'Recebemos o pedido para excluir sua conta',
    preheader: 'Você tem 7 dias para desistir.',
    footer: OWN_ACCOUNT_FOOTER,
    blocks: [
      greeting(notice.firstName),
      paragraph(`${opening} Você perde o acesso em ${day}.`),
      paragraph('O que sai:'),
      ...notice.deletedWeddings.map(({ couple, deletionDate }) =>
        paragraph(`O casamento de ${couple}, em ${phrase(deletionDate)}.`),
      ),
      paragraph(`Sua conta, em ${day}.`),
      paragraph(
        'O que fica, por quanto tempo: os registros que a lei manda guardar, como pagamentos, pelo prazo legal.',
      ),
      ...(notice.keepsEmailForPayouts ? [paragraph(KEPT_FOR_PAYOUTS_LINE)] : []),
      ...notice.holds.map(({ kind, until }) =>
        paragraph(
          `Parte da exclusão espera ${HOLD_NAME[kind]}, até ${until ? phrase(until) : 'terminar'}.`,
        ),
      ),
      ...notice.keptWeddings.map(({ couple }) =>
        paragraph(`O casamento de ${couple} continua com a outra pessoa.`),
      ),
      ...(notice.blocked
        ? [withdrawByEmail(day)]
        : [
            paragraph(
              `Para desistir, entre no Kore até ${day} e use Cancelar a exclusão. Só entrar não cancela.`,
            ),
            { kind: 'button', text: 'Abrir o Kore', href: url } satisfies EmailBlock,
          ]),
      paragraph(
        notice.openedByAdmin || notice.blocked
          ? NOT_REQUESTED_LINE
          : 'Se não foi você, entre no Kore, cancele a exclusão e escreva para suporte@kore.com.br.',
      ),
    ],
  });
}

/**
 * Ao outro dono (Voz, E-mails 11a e 11b; decisão 491(2)): o casamento que fica com ele, ou o
 * que agora sai junto, porque ele também tinha pedido.
 */
export function accountDeletionOtherOwnerEmail({
  notice,
  url,
  now,
}: {
  notice: AccountDeletionOtherOwnerNotice;
  url: string;
  now: Date;
}): EmailMessage {
  const day = phraseDay({ day: notice.accessEndsOn, now });
  const name = notice.requesterFirstName;
  const requester = name || 'A outra pessoa do casal';
  const open: EmailBlock = { kind: 'button', text: 'Abrir o Kore', href: url };
  const base = { to: notice.to, footer: WEDDING_FOOTER };
  if (notice.outcome === 'deleted')
    return message({
      ...base,
      subject: 'Agora o casamento também será excluído',
      preheader: 'As duas pessoas do casal pediram a exclusão.',
      blocks: [
        greeting(notice.firstName),
        paragraph(
          `${requester} também pediu para excluir a conta. Com isso, o casamento de vocês será excluído em ${day}, e o site saiu do ar.`,
        ),
        ...(notice.withdrawInWritingBy
          ? [
              paragraph(
                `Para desistir da sua exclusão e manter o casamento, escreva para privacidade@kore.com.br até ${phraseDay({ day: notice.withdrawInWritingBy, now })}.`,
              ),
            ]
          : [paragraph('Se você cancelar a sua exclusão, o casamento continua.'), open]),
      ],
    });
  const subject = `${requester} pediu para excluir a conta`;
  // O casamento já ia sair pela exclusão do próprio casal: não fica com ninguém (492(1)).
  if (notice.outcome === 'already_leaving')
    return message({
      ...base,
      subject,
      preheader: oneStop(`O acesso sai em ${day}.`),
      blocks: [
        greeting(notice.firstName),
        paragraph(`${requester} pediu para excluir a conta no Kore. O acesso sai em ${day}.`),
        open,
      ],
    });
  return message({
    ...base,
    subject,
    preheader: 'O casamento continua com você.',
    blocks: [
      greeting(notice.firstName),
      paragraph(
        `${requester} pediu para excluir a conta no Kore e sai do casamento de vocês em ${day}.`,
      ),
      paragraph(
        `O casamento, o site e a lista continuam com você. ${
          name
            ? `O nome de ${name} continua no site até você mudar.`
            : 'Os nomes do casal continuam no site até você mudar.'
        }`,
      ),
      paragraph(
        `Confira também a chave Pix: um pedido feito por ${name || 'essa pessoa'} e ainda não concluído é cancelado.`,
      ),
      open,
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
  const day = phraseDay({ day: notice.accessEndsOn, now });
  return message({
    to: notice.to,
    subject: 'Amanhã você perde o acesso ao Kore',
    preheader: 'Hoje ainda dá para cancelar a exclusão.',
    footer: OWN_ACCOUNT_FOOTER,
    blocks: [
      greeting(notice.firstName),
      paragraph(`Sua conta será excluída, e amanhã, ${day}, você perde o acesso.`),
      ...(notice.blocked
        ? [withdrawByEmail(day), paragraph(NOT_REQUESTED_LINE)]
        : [
            paragraph(
              'Para manter a conta, cancele a exclusão hoje. Só entrar no Kore não cancela.',
            ),
            { kind: 'button', text: 'Cancelar a exclusão', href: url } satisfies EmailBlock,
            paragraph('Se não foi você, cancele agora e escreva para suporte@kore.com.br.'),
          ]),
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
  const kept = notice.keepsEmailForPayouts;
  return message({
    to: notice.to,
    subject: 'Sua conta do Kore foi excluída',
    preheader: 'Veja o que saiu e o que fica guardado.',
    footer: kept
      ? 'Você ainda recebe um e-mail a cada repasse das suas comissões.'
      : 'Este é o último e-mail sobre esta conta.',
    closing: PRIVACY_LINE,
    blocks: [
      greeting(notice.firstName),
      ...(kept
        ? [
            paragraph('Excluímos sua conta.'),
            paragraph(
              'Guardamos seu e-mail até o último repasse das suas comissões, só para avisar você. Os registros de pagamento, com a sua chave Pix, ficam pelo prazo legal.',
            ),
          ]
        : [
            paragraph('Excluímos sua conta e seus dados pessoais.'),
            paragraph(
              'Guardamos só o que a lei manda, como registros de pagamento, pelo prazo legal.',
            ),
          ]),
      paragraph('Se quiser voltar, é só criar uma conta nova.'),
    ],
  });
}

/** O e-mail de contato do casamento passou a ser o de quem ficou (Conta RN12; textos das decisões 488 e 496(2)). */
export function accountDeletionContactMovedEmail({
  notice,
}: {
  notice: AccountDeletionContactMovedNotice;
}): EmailMessage {
  return message({
    to: notice.to,
    subject: 'Seu e-mail agora é o contato do casamento',
    preheader: notice.leftOwner
      ? 'A outra pessoa do casal excluiu a conta.'
      : 'Quem era o contato excluiu a conta no Kore.',
    footer: WEDDING_FOOTER,
    blocks: [
      greeting(notice.firstName),
      paragraph(
        notice.leftOwner
          ? 'A outra pessoa do casal excluiu a conta. Por isso, o e-mail de contato do site agora é o seu e-mail de login.'
          : 'O e-mail de contato do site era de uma pessoa que excluiu a conta no Kore. Por isso, o contato agora é o seu e-mail de login.',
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
    closing: PRIVACY_LINE,
    blocks: [
      greeting(notice.firstName),
      paragraph(
        successor
          ? `Quem respondia pela assessoria ${notice.organizationName} excluiu a conta e indicou você. Agora você responde por ela no Kore.`
          : `Quem respondia pela assessoria ${organizationName} excluiu a conta e indicou ${successorFirstName || 'outra pessoa da equipe para responder por ela'}. Você segue trabalhando normalmente.`,
      ),
    ],
  });
}
