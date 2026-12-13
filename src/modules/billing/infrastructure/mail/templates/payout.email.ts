import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import {
  renderEmailHtml,
  SUPPORT_LINE,
  type EmailBlock,
} from '@/modules/access/infrastructure/mail/templates/email-layout';

/** O rodapé: por que a pessoa recebe (a Pena revisa na fase de Docs). */
const FOOTER = 'Você recebeu este e-mail porque pediu um repasse no Kore.';
const CLOSING_FOOTER =
  'Você recebeu este e-mail porque tinha um saldo a receber quando sua conta no Kore foi excluída.';

function message({
  to,
  subject,
  preheader,
  blocks,
  closing = SUPPORT_LINE,
  footer = FOOTER,
}: {
  to: string;
  subject: string;
  preheader: string;
  blocks: EmailBlock[];
  closing?: string;
  footer?: string;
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

/** "Olá, {nome}." com ponto; "Olá!" sem nome (decisão 302(3)). */
const hello = (firstName: string | null) => (firstName ? `Olá, ${firstName}.` : 'Olá!');

/** "Repasse pago" (Repasse RN08; textos da Pena, decisão 302(4)): só e-mail, sem valor. */
export function payoutPaidEmail({
  to,
  firstName,
  url,
}: {
  to: string;
  firstName: string | null;
  url: string;
}): EmailMessage {
  return message({
    to,
    subject: 'Repasse pago',
    preheader: 'O Pix foi enviado para sua chave.',
    blocks: [
      { kind: 'paragraph', text: hello(firstName) },
      {
        kind: 'paragraph',
        text: 'O Kore pagou seu repasse por Pix. O comprovante está em Repasses, no Kore.',
      },
      { kind: 'button', text: 'Ver repasses', href: url },
    ],
  });
}

/**
 * O repasse pago a quem já excluiu a conta, o de encerramento ou um comum (Voz, e-mail 12;
 * Conta RN15; 499(1)): sem botão, porque a conta não entra mais, e sem valor.
 */
export function closingPayoutPaidEmail({
  to,
  firstName,
  moreToCome,
}: {
  to: string;
  firstName: string | null;
  /** Ainda sai outro repasse: o texto final só vai no último (529). */
  moreToCome: boolean;
}): EmailMessage {
  return message({
    to,
    subject: moreToCome
      ? 'Pagamos um repasse da sua conta do Kore'
      : 'Pagamos o saldo da sua conta do Kore',
    preheader: 'O Pix foi enviado para sua chave.',
    blocks: [
      { kind: 'paragraph', text: hello(firstName) },
      {
        kind: 'paragraph',
        text: moreToCome
          ? 'Enviamos por Pix o saldo que já estava disponível na sua conta, que foi encerrada. Confira no extrato do banco.'
          : 'Enviamos por Pix o saldo de comissões da sua conta, que foi encerrada. Confira no extrato do banco.',
      },
      ...(moreToCome
        ? [
            {
              kind: 'paragraph' as const,
              text: 'O que ainda for liberado das suas comissões também vai por Pix, e avisamos você por e-mail.',
            },
          ]
        : []),
    ],
    closing: 'Não encontrou o Pix? Escreva para privacidade@kore.com.br.',
    footer: CLOSING_FOOTER,
  });
}

/**
 * "Repasse recusado" (Repasse RN07 e RN08; textos da Pena, decisão 302(4)): só
 * e-mail, sem valor; o motivo fica no app.
 */
export function payoutRejectedEmail({
  to,
  firstName,
  url,
}: {
  to: string;
  firstName: string | null;
  url: string;
}): EmailMessage {
  return message({
    to,
    subject: 'Repasse recusado',
    preheader: 'Suas comissões voltaram ao saldo.',
    blocks: [
      { kind: 'paragraph', text: hello(firstName) },
      {
        kind: 'paragraph',
        text: 'Seu pedido de repasse foi recusado. Veja o motivo em Repasses: as comissões voltaram ao saldo disponível, e você pode pedir de novo agora.',
      },
      { kind: 'button', text: 'Ver repasses', href: url },
    ],
  });
}
