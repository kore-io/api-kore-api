import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import type { EventStaffInvitationEmail } from '@/modules/access/application/ports/event-staff-mailer.port';
import { renderEmailHtml, SUPPORT_LINE, type EmailBlock } from './email-layout';

const RESENT = 'Este é um convite novo. O link do anterior deixou de funcionar.';

/**
 * O convite da equipe do evento (Equipe do evento RN04; texto 44, decisão 410):
 * só o nome do casal e quem convidou, sem data nem cidade; o link nunca no assunto.
 */
export function eventStaffInvitationEmail({
  email,
  url,
}: {
  email: EventStaffInvitationEmail;
  url: string;
}): EmailMessage {
  const [partner1, partner2] = email.partnerNames;
  const couple = `${partner1} e ${partner2}`;
  const { inviterName } = email;
  const preheader = 'Você vai fazer o check-in e mudar convidados de mesa.';
  const footer = `Você recebeu este e-mail porque ${inviterName} convidou este endereço no Kore.`;
  const paragraph = (text: string): EmailBlock => ({ kind: 'paragraph', text });
  const blocks: EmailBlock[] = [
    paragraph('Olá!'),
    paragraph(
      `${inviterName} convidou você para ajudar no casamento de ${couple}, no dia da festa.`,
    ),
    paragraph(
      'Você vai ler o QR dos convites, marcar quem chegou e, se precisar, mudar alguém de mesa. O acesso é só para este casamento e só para os dias da festa. Ao abrir o convite, você vê o dia e a cidade.',
    ),
    paragraph(
      'Entre na véspera. Na porta da festa o sinal pode falhar, e o código de entrada chega por e-mail. Use este mesmo e-mail para entrar.',
    ),
    paragraph(
      'Cuide dos dados dos convidados: não guarde listas, arquivos nem fotos de tela no seu aparelho.',
    ),
    ...(email.resent ? [paragraph(RESENT)] : []),
    { kind: 'button', text: 'Ver o convite', href: url },
    paragraph(
      'O convite vale até o fim do dia do evento ou por 30 dias, o que vier antes, e só pode ser usado uma vez.',
    ),
  ];
  const text = [
    ...blocks.map((block) =>
      block.kind === 'button' ? `${block.text}: ${block.href ?? ''}` : block.text,
    ),
    SUPPORT_LINE,
    footer,
  ].join('\n\n');

  return {
    to: email.to,
    subject: `${inviterName} convidou você para ajudar no casamento de ${couple}`,
    text,
    html: renderEmailHtml({ preheader, blocks, footer }),
  };
}
