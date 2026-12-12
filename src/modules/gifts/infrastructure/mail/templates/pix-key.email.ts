import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import { formatDayAndHour } from '@/shared/kernel/time/day-and-hour';
import {
  renderEmailHtml,
  SUPPORT_LINE,
  type EmailBlock,
} from '@/modules/access/infrastructure/mail/templates/email-layout';
import type { PixKeyDropReason } from '@/modules/gifts/application/ports/pix-key-drop.port';
import type { PixKeyNotice } from '@/modules/gifts/application/ports/pix-key-emails.port';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';

/** Os rodapés (RN14), cada um com o motivo do envio. */
const FOOTER = {
  registration:
    'Você recebeu este e-mail porque o cadastro de uma chave Pix foi pedido no casamento de vocês no Kore.',
  change: 'Você recebeu este e-mail porque a troca da chave Pix dos presentes foi pedida no Kore.',
  holder:
    'Você recebeu este e-mail porque a mudança do nome ou da cidade da chave Pix foi pedida no Kore.',
  changeCanceled:
    'Você recebeu este e-mail porque a troca da chave Pix dos presentes foi cancelada no Kore.',
  registrationCanceled:
    'Você recebeu este e-mail porque o cadastro de uma chave Pix foi cancelado no casamento de vocês no Kore.',
  holderCanceled:
    'Você recebeu este e-mail porque a mudança do nome ou da cidade da chave Pix foi cancelada no Kore.',
  pixLikeText: 'Você recebeu este e-mail porque faz parte deste casamento no Kore.',
  // O mesmo do aviso da troca de e-mail: quem lê pode não fazer parte de casamento nenhum.
  oldEmail: 'Você recebeu este e-mail porque este era o endereço da sua conta no Kore.',
  systemCanceled:
    'Você recebeu este e-mail porque um pedido sobre a chave Pix dos presentes foi cancelado no Kore.',
} as const;

/** O e-mail 7: o motivo da queda em palavras e o que ela desfez (RN14). */
const DROP_REASON: Record<PixKeyDropReason, string> = {
  blocked: 'O site de vocês foi bloqueado.',
  deletion_scheduled: 'A exclusão do casamento foi agendada.',
  requester_removed: 'Quem fez o pedido não está mais no casamento no Kore.',
  access_email_changed: 'O suporte trocou o e-mail de acesso de uma das pessoas do casal.',
  own_email_changed: 'Uma das pessoas do casal trocou o e-mail de acesso.',
};

const DROPPED: Record<PixKeyKind, { subject: string; result: string }> = {
  change: {
    subject: 'Troca da chave Pix cancelada',
    result: 'Por isso, a troca da chave Pix foi cancelada. A chave atual continua valendo.',
  },
  first: {
    subject: 'Cadastro da chave Pix cancelado',
    result: 'Por isso, o cadastro da chave Pix foi cancelado.',
  },
  holder: {
    subject: 'Mudança na chave Pix cancelada',
    result: 'Por isso, a mudança foi cancelada. O nome e a cidade atuais continuam.',
  },
};

/** A chave que espera o Cancelar da troca de um e-mail de acesso (Conta RN04). */
const AFTER_EMAIL_CHANGE_SECURITY =
  'Se vocês não combinaram isso, escreva agora para suporte@kore.com.br.';

/** A linha de segurança de todo aviso de cancelamento. */
const NEITHER_CANCELED =
  'Se nenhuma das duas pessoas do casal cancelou, escreva para suporte@kore.com.br.';

interface Content {
  subject: string;
  /** Sem a chave e sem o nome do titular, como o assunto (decisão 302(2)). */
  preheader: string;
  blocks: EmailBlock[];
  /** Ausente só quando o corpo já diz o que fazer. */
  security?: string;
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
    case 'first_confirmed': {
      if (notice.activeFrom) {
        const from = formatDayAndHour({ at: notice.activeFrom, timezone: notice.weddingTimezone });
        return {
          subject: 'A chave Pix dos presentes foi cadastrada',
          preheader: 'Ela ainda não vale.',
          blocks: [
            paragraph(
              `${notice.requesterName} cadastrou a chave Pix ${notice.keyMasked}, no nome de ${notice.holderName}. Como um e-mail de acesso foi trocado há pouco, ela vale a partir de ${from}.`,
            ),
            button('Ver a chave Pix', notice.screenUrl),
          ],
          security: AFTER_EMAIL_CHANGE_SECURITY,
          footer: FOOTER.registration,
        };
      }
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
    }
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
            notice.afterEmailChange
              ? `A nova chave Pix ${notice.keyMasked}, no nome de ${notice.holderName}, vale a partir de ${from}, porque um e-mail de acesso foi trocado há pouco. Até lá, o site usa a atual.`
              : `A nova chave Pix ${notice.keyMasked}, no nome de ${notice.holderName}, vale a partir de ${from}. Até lá, o site usa a atual.`,
          ),
          button('Cancelar a troca', notice.cancelUrl),
        ],
        security: notice.afterEmailChange
          ? AFTER_EMAIL_CHANGE_SECURITY
          : 'Se vocês não pediram essa troca, cancele agora e escreva para suporte@kore.com.br.',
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
    case 'system_canceled':
      return {
        subject: DROPPED[notice.kind].subject,
        preheader: 'Veja o motivo neste e-mail.',
        blocks: [
          paragraph(DROP_REASON[notice.reason]),
          paragraph(DROPPED[notice.kind].result),
          button('Ver a chave Pix', notice.screenUrl),
        ],
        security: 'Se tiver dúvidas sobre o motivo, escreva para suporte@kore.com.br.',
        footer: FOOTER.systemCanceled,
      };
    case 'pix_like_text':
      if (notice.toOldEmail)
        return {
          subject: 'Confira um texto do site de vocês',
          preheader: 'Ele parece ter uma chave Pix.',
          blocks: [
            paragraph(
              'O site de um casamento ligado a este endereço recebeu um texto que parece ter uma chave Pix. Se você não reconhece, cancele a troca de e-mail pelo aviso que enviamos antes ou escreva para suporte@kore.com.br.',
            ),
          ],
          footer: FOOTER.oldEmail,
        };
      return {
        subject: 'Confira um texto do site de vocês',
        preheader: 'Ele parece ter uma chave Pix.',
        blocks: [
          paragraph(
            `${notice.actorName ?? 'Alguém do casamento'} salvou no site um texto que parece ter uma chave Pix, em: ${notice.sections.join(', ')}.`,
          ),
          paragraph('Quem abrir o site vai ver. Confiram se a chave é de vocês.'),
          ...(notice.siteUrl ? [button('Ver o site', notice.siteUrl)] : []),
        ],
        security:
          'Se vocês não combinaram isso, apaguem o texto e escrevam para suporte@kore.com.br.',
        footer: FOOTER.pixLikeText,
      };
    case 'change_canceled':
      return {
        subject: 'Troca da chave Pix cancelada',
        preheader: 'A chave atual continua valendo.',
        blocks: [
          paragraph(
            'A troca da chave Pix dos presentes foi cancelada. A chave atual continua valendo.',
          ),
          button('Ver a chave Pix', notice.screenUrl),
        ],
        security: NEITHER_CANCELED,
        footer: FOOTER.changeCanceled,
      };
    case 'registration_canceled':
      return {
        subject: 'Cadastro da chave Pix cancelado',
        preheader: 'A chave do pedido não vai para o site.',
        blocks: [
          paragraph(
            'O cadastro da chave Pix dos presentes foi cancelado. A chave desse pedido não vai para o site. Vocês podem fazer o cadastro de novo.',
          ),
          button('Ver a chave Pix', notice.screenUrl),
        ],
        security: NEITHER_CANCELED,
        footer: FOOTER.registrationCanceled,
      };
    case 'holder_canceled':
      return {
        subject: 'Mudança na chave Pix cancelada',
        preheader: 'O nome e a cidade atuais continuam.',
        blocks: [
          paragraph(
            'A mudança do nome ou da cidade da chave Pix dos presentes foi cancelada. O nome e a cidade atuais continuam.',
          ),
          button('Ver a chave Pix', notice.screenUrl),
        ],
        security: NEITHER_CANCELED,
        footer: FOOTER.holderCanceled,
      };
  }
}

/** Saudação, corpo, linha de segurança, suporte e rodapé (RN14). O HTML escapa tudo. */
export function pixKeyEmail({ notice }: { notice: PixKeyNotice }): EmailMessage {
  const { subject, preheader, blocks, security, footer } = content(notice);
  const greeting = notice.firstName ? `Olá, ${notice.firstName}.` : 'Olá!';
  const all = [paragraph(greeting), ...blocks, ...(security ? [paragraph(security)] : [])];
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
