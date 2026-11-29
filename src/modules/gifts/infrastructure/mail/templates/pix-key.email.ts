import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import { formatDayAndHour } from '@/shared/kernel/time/day-and-hour';
import {
  renderEmailHtml,
  SUPPORT_LINE,
  type EmailBlock,
} from '@/modules/access/infrastructure/mail/templates/email-layout';
import type { PixKeyNotice } from '@/modules/gifts/application/ports/pix-key-mailer.port';

/** Os rodapés (RN14), cada um com o motivo do envio. */
const FOOTER = {
  registration:
    'Você recebeu este e-mail porque o cadastro de uma chave Pix foi pedido no casamento de vocês no Kore.',
  change: 'Você recebeu este e-mail porque a troca da chave Pix dos presentes foi pedida no Kore.',
  holder:
    'Você recebeu este e-mail porque a mudança do nome ou da cidade da chave Pix foi pedida no Kore.',
} as const;

interface Content {
  subject: string;
  /** Sem a chave e sem o nome do titular, como o assunto (decisão 302(2)). */
  preheader: string;
  blocks: EmailBlock[];
  security: string;
  footer: string;
}

const paragraph = (text: string): EmailBlock => ({ kind: 'paragraph', text });
const button = (text: string, href: string): EmailBlock => ({ kind: 'button', text, href });

function content(notice: PixKeyNotice): Content {
  switch (notice.email) {
    case 'first_confirm':
      return {
        subject: 'Confirme a chave Pix dos presentes',
        preheader: 'O link vale por 30 minutos.',
        blocks: [
          paragraph(
            `Para confirmar a chave Pix ${notice.keyMasked}, no nome de ${notice.holderName}, use o botão abaixo. Ele vale por 30 minutos.`,
          ),
          button('Confirmar chave Pix', notice.confirmUrl),
        ],
        security: 'Se não foi você, não use o botão e escreva para suporte@kore.com.br.',
        footer: FOOTER.registration,
      };
    case 'first_requested':
      return {
        subject: 'Pedido de cadastro da chave Pix',
        preheader: 'Dá para cancelar sem entrar no Kore.',
        blocks: [
          paragraph(
            `${notice.requesterName} pediu o cadastro da chave Pix ${notice.keyMasked}, no nome de ${notice.holderName}, para os presentes de vocês.`,
          ),
          paragraph(
            'Se o cadastro for confirmado, a chave passa a valer na hora. Dá para cancelar só antes disso.',
          ),
          button('Cancelar o cadastro', notice.cancelUrl),
        ],
        security:
          'Se vocês não combinaram esse cadastro, cancele agora e escreva para suporte@kore.com.br.',
        footer: FOOTER.registration,
      };
    case 'first_confirmed':
      return {
        subject: 'A chave Pix dos presentes foi cadastrada',
        preheader: 'Ela já vale.',
        blocks: [
          paragraph(
            `${notice.requesterName} cadastrou a chave Pix ${notice.keyMasked}, no nome de ${notice.holderName}. Ela já vale para os presentes de vocês.`,
          ),
          button('Ver a chave Pix', notice.screenUrl),
        ],
        security:
          'Se você não reconhecer esta chave, desligue a seção Presentes no Editor do site, salve e escreva agora para suporte@kore.com.br.',
        footer: FOOTER.registration,
      };
    case 'change_confirm':
      return {
        subject: 'Confirme a troca da chave Pix',
        preheader: 'O link vale por 30 minutos.',
        blocks: [
          paragraph(
            `Para confirmar a troca para a chave Pix ${notice.keyMasked}, no nome de ${notice.holderName}, use o botão abaixo. Ele vale por 30 minutos.`,
          ),
          paragraph(
            'A nova chave passa a valer 48 horas depois da confirmação. Até lá, o site usa a atual.',
          ),
          button('Confirmar a troca', notice.confirmUrl),
          { kind: 'link', text: 'Cancelar a troca', href: notice.cancelUrl },
        ],
        security: 'Se não foi você, cancele a troca e escreva para suporte@kore.com.br.',
        footer: FOOTER.change,
      };
    case 'change_requested':
      return {
        subject: 'Pedido de troca da chave Pix',
        preheader: 'Dá para cancelar sem entrar no Kore.',
        blocks: [
          paragraph(
            `${notice.requesterName} pediu a troca da chave Pix dos presentes para ${notice.keyMasked}, no nome de ${notice.holderName}.`,
          ),
          paragraph(
            'Se for confirmada, a nova chave passa a valer 48 horas depois. Até lá, o site usa a atual.',
          ),
          button('Cancelar a troca', notice.cancelUrl),
        ],
        security:
          'Se vocês não combinaram essa troca, cancele agora e escreva para suporte@kore.com.br.',
        footer: FOOTER.change,
      };
    case 'change_confirmed': {
      const from = formatDayAndHour({ at: notice.activeFrom, timezone: notice.weddingTimezone });
      return {
        subject: 'Troca da chave Pix confirmada',
        preheader: 'Dá para cancelar antes de a nova chave valer.',
        blocks: [
          paragraph(
            `A nova chave Pix ${notice.keyMasked}, no nome de ${notice.holderName}, vale a partir de ${from}. Até lá, o site usa a atual.`,
          ),
          button('Cancelar a troca', notice.cancelUrl),
        ],
        security:
          'Se vocês não pediram essa troca, cancele agora e escreva para suporte@kore.com.br.',
        footer: FOOTER.change,
      };
    }
    case 'holder_confirm':
      return {
        subject: 'Confirme a mudança na chave Pix',
        preheader: 'O link vale por 30 minutos.',
        blocks: [
          paragraph(
            `Para mudar o nome e a cidade da chave Pix dos presentes para ${notice.holderName} · ${notice.city}, use o botão abaixo. Ele vale por 30 minutos. A chave não muda.`,
          ),
          button('Confirmar a mudança', notice.confirmUrl),
        ],
        security: 'Se não foi você, não use o botão e escreva para suporte@kore.com.br.',
        footer: FOOTER.holder,
      };
    case 'holder_requested':
      return {
        subject: 'Pedido de mudança na chave Pix',
        preheader: 'A mudança ainda precisa ser confirmada.',
        blocks: [
          paragraph(
            `${notice.requesterName} pediu para mudar o nome e a cidade da chave Pix dos presentes para ${notice.holderName} · ${notice.city}. A chave não muda.`,
          ),
          button('Ver a chave Pix', notice.screenUrl),
        ],
        security: 'Se vocês não combinaram essa mudança, escreva para suporte@kore.com.br.',
        footer: FOOTER.holder,
      };
    case 'holder_changed':
      return {
        subject: 'Nome ou cidade da chave Pix mudou',
        preheader: 'A mudança já vale.',
        blocks: [
          paragraph(
            `A chave Pix dos presentes agora está com ${notice.holderName} · ${notice.city}. A chave continua a mesma.`,
          ),
          button('Ver a chave Pix', notice.screenUrl),
        ],
        security: 'Se nenhuma das duas pessoas do casal pediu, escreva para suporte@kore.com.br.',
        footer: FOOTER.holder,
      };
  }
}

/** Saudação, corpo, linha de segurança, suporte e rodapé (RN14). O HTML escapa tudo. */
export function pixKeyEmail({ notice }: { notice: PixKeyNotice }): EmailMessage {
  const { subject, preheader, blocks, security, footer } = content(notice);
  const greeting = notice.firstName ? `Olá, ${notice.firstName}.` : 'Olá!';
  const all = [paragraph(greeting), ...blocks, paragraph(security)];
  const text = [
    ...all.map((block) => (block.href ? `${block.text}: ${block.href}` : block.text)),
    SUPPORT_LINE,
    footer,
  ].join('\n\n');
  return {
    to: notice.to,
    subject,
    text,
    html: renderEmailHtml({ preheader, blocks: all, footer }),
  };
}
