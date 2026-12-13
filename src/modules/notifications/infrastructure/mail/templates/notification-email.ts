import type { CommissionEmailContent } from '@/modules/notifications/application/ports/commission-email-store.port';
import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import {
  renderEmailHtml,
  SUPPORT_LINE,
  type EmailBlock,
} from '@/modules/access/infrastructure/mail/templates/email-layout';
import { amountInReais } from '@/shared/kernel/money/amount-in-reais';

/** Um grupo do payload da notificação (Central RN04). */
export interface EmailGroup {
  partyId: string;
  name: string;
  confirmed: number;
  declined: number;
  /** ISO 8601. */
  at: string;
}

/** No máximo um e-mail "Na hora" a cada 15 minutos (E-mail e push RN03). */
export const IMMEDIATE_WINDOW_MS = 15 * 60_000;
/** O Resumo diário sai a partir das 20h no fuso do casamento (RN04). */
export const DIGEST_HOUR = 20;

/**
 * Os grupos que ainda não foram por e-mail (RN02; decisão 217(b)): os do
 * payload com `at > emailedThrough`. O mesmo grupo em mais de uma notificação
 * entra uma vez, com a resposta mais nova; na ordem em que responderam.
 */
export function pendingGroups({
  payloads,
  emailedThrough,
}: {
  payloads: readonly unknown[];
  emailedThrough: Date | null;
}): EmailGroup[] {
  const latest = new Map<string, EmailGroup>();
  for (const payload of payloads)
    for (const entry of Array.isArray(payload) ? (payload as EmailGroup[]) : []) {
      const at = Date.parse(entry.at);
      if (Number.isNaN(at) || (emailedThrough && at <= emailedThrough.getTime())) continue;
      const current = latest.get(entry.partyId);
      if (!current || Date.parse(current.at) < at) latest.set(entry.partyId, entry);
    }
  return [...latest.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** O `at` mais novo entre os grupos mandados: o novo `emailedThrough`. */
export function newestAt({ groups }: { groups: readonly { at: string }[] }): Date {
  return new Date(Math.max(...groups.map((group) => Date.parse(group.at))));
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "a, b e c" (sem a parte vazia). */
function joinParts(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
}

/** "3 confirmados, 1 recusado": a parte com zero sai (RN03). */
export function groupLine({ group }: { group: EmailGroup }): string {
  const parts = [
    group.confirmed > 0 ? plural(group.confirmed, 'confirmado', 'confirmados') : null,
    group.declined > 0 ? plural(group.declined, 'recusado', 'recusados') : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? `${group.name}: ${parts.join(', ')}` : group.name;
}

/** "No total, o casamento tem 96 confirmados, 18 recusados e 28 pendentes." (Grupos RN13). */
export function totalsLine({
  confirmed,
  declined,
  pending,
}: {
  confirmed: number;
  declined: number;
  pending: number;
}): string {
  const parts = [
    confirmed > 0 ? plural(confirmed, 'confirmado', 'confirmados') : null,
    declined > 0 ? plural(declined, 'recusado', 'recusados') : null,
    pending > 0 ? plural(pending, 'pendente', 'pendentes') : null,
  ].filter((part): part is string => part !== null);
  return `No total, o casamento tem ${joinParts(parts)}.`;
}

/** O nome do grupo no assunto, sem quebra de linha (RN06; R8-9). */
const oneLine = (text: string) => text.replace(/[\r\n]+/g, ' ').trim();

export interface EmailContext {
  to: string;
  /** O primeiro nome de quem recebe; nulo sem nome. */
  firstName: string | null;
  groups: readonly EmailGroup[];
  totals: { confirmed: number; declined: number; pending: number };
  /** APP_URL/app/convidados. */
  guestsUrl: string;
  /** O link direto para Configurações › Notificações (R8-9). */
  settingsUrl: string;
}

function message({
  context,
  subject,
  preheader,
  intro,
  footer,
}: {
  context: EmailContext;
  subject: string;
  preheader: string;
  intro: string;
  footer: string;
}): EmailMessage {
  const blocks: EmailBlock[] = [
    { kind: 'paragraph', text: context.firstName ? `Olá, ${context.firstName}.` : 'Olá!' },
    { kind: 'paragraph', text: intro },
    ...context.groups.map((group) => ({ kind: 'paragraph' as const, text: groupLine({ group }) })),
    { kind: 'paragraph', text: totalsLine(context.totals) },
    { kind: 'button', text: 'Ver a lista de convidados', href: context.guestsUrl },
  ];
  const footerWithLink = `${footer} ${context.settingsUrl}`;
  const text = [
    ...blocks.map((block) =>
      block.kind === 'button' ? `${block.text}: ${block.href ?? ''}` : block.text,
    ),
    SUPPORT_LINE,
    footerWithLink,
  ].join('\n\n');
  return {
    to: context.to,
    subject: oneLine(subject),
    text,
    // Os nomes de grupo são escapados pelo layout (RN06).
    html: renderEmailHtml({ preheader, blocks, footer: footerWithLink }),
  };
}

/** O e-mail "Na hora" (RN03; Pena). */
export function immediateEmail({ context }: { context: EmailContext }): EmailMessage {
  const [first] = context.groups;
  return message({
    context,
    subject:
      context.groups.length === 1
        ? `${first.name} respondeu o convite`
        : `${context.groups.length} grupos responderam o convite`,
    // Sem nome nem número: aparece na tela bloqueada.
    preheader: 'Confira as respostas no Kore.',
    intro: 'Chegaram respostas ao convite do casamento de vocês:',
    footer:
      'Você recebe este e-mail porque escolheu receber as respostas na hora. Para mudar, abra Configurações › Notificações no Kore.',
  });
}

const digestIntro = ({ count }: { count: number }) =>
  count === 1
    ? 'Hoje, 1 grupo respondeu o convite:'
    : `Hoje, ${count} grupos responderam o convite:`;

/** O Resumo diário às 20h só com respostas (RN04; Pena). */
export function digestEmail({ context }: { context: EmailContext }): EmailMessage {
  const count = context.groups.length;
  return message({
    context,
    subject:
      count === 1
        ? 'Resumo do dia: 1 grupo respondeu'
        : `Resumo do dia: ${count} grupos responderam`,
    preheader: 'As respostas de hoje ao convite.',
    intro: digestIntro({ count }),
    footer: DIGEST_FOOTER,
  });
}

/** A hora local (0 a 23) no fuso do casamento. */
export function localHour({ at, timezone }: { at: Date; timezone: string }): number {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(at),
  );
}

/** Um presente informado do payload da notificação (Presentes informados RN10). */
export interface EmailGift {
  declaredGiftId: string;
  /** Nulo: o grupo foi expurgado (RN13). */
  name: string | null;
  amountCents: number;
  /** ISO 8601. */
  at: string;
}

/** Os avisos do payload com `at > giftEmailedThrough`, na ordem em que chegaram. */
export function pendingGifts({
  payloads,
  emailedThrough,
}: {
  payloads: readonly unknown[];
  emailedThrough: Date | null;
}): EmailGift[] {
  const entries = new Map<string, EmailGift>();
  for (const payload of payloads)
    for (const entry of Array.isArray(payload) ? (payload as EmailGift[]) : []) {
      const at = Date.parse(entry.at);
      if (Number.isNaN(at) || (emailedThrough && at <= emailedThrough.getTime())) continue;
      entries.set(entry.declaredGiftId, entry);
    }
  return [...entries.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const REMOVED_PARTY = 'Um grupo removido';
const CHECK_STATEMENT = 'Confira cada valor no seu extrato.';
const GIFTS_BUTTON = 'Ver presentes informados';

/** "Família Rocha informou um presente de R$ 500" (RN11): o grupo e o valor, sem a mensagem. */
export function giftLine({ gift }: { gift: EmailGift }): string {
  const amount = amountInReais({ amountCents: gift.amountCents });
  return `${gift.name ?? REMOVED_PARTY} informou um presente de ${amount}`;
}

/** O que os e-mails dos presentes levam. */
export interface GiftEmailContext {
  to: string;
  firstName: string | null;
  gifts: readonly EmailGift[];
  /** Os avisos que o teto de 50 deixou de fora do Resumo (decisão 409(1)); 0 se faltar. */
  omitted?: number;
  /** APP_URL/app/presentes/informados. */
  giftsUrl: string;
  settingsUrl: string;
}

function compose({
  to,
  subject,
  preheader,
  blocks,
  footer,
  settingsUrl,
}: {
  to: string;
  subject: string;
  preheader: string;
  blocks: EmailBlock[];
  footer: string;
  settingsUrl: string;
}): EmailMessage {
  const footerWithLink = `${footer} ${settingsUrl}`;
  const text = [
    ...blocks.map((block) =>
      block.kind === 'button' ? `${block.text}: ${block.href ?? ''}` : block.text,
    ),
    SUPPORT_LINE,
    footerWithLink,
  ].join('\n\n');
  return {
    to,
    subject: oneLine(subject),
    text,
    html: renderEmailHtml({ preheader, blocks, footer: footerWithLink }),
  };
}

const greeting = (firstName: string | null): EmailBlock => ({
  kind: 'paragraph',
  text: firstName ? `Olá, ${firstName}.` : 'Olá!',
});
const paragraph = (text: string): EmailBlock => ({ kind: 'paragraph', text });
/** "e mais 3 presentes." (decisão 409(1)). */
export const omittedLine = ({ omitted }: { omitted: number }): string =>
  `e mais ${omitted} ${omitted === 1 ? 'presente' : 'presentes'}.`;
const giftBlocks = (gifts: readonly EmailGift[], omitted = 0): EmailBlock[] => [
  ...gifts.map((gift) => paragraph(giftLine({ gift }))),
  ...(omitted > 0 ? [paragraph(omittedLine({ omitted }))] : []),
  paragraph(CHECK_STATEMENT),
];

const DIGEST_FOOTER =
  'Você recebe este resumo porque escolheu o resumo diário. Para mudar, abra Configurações › Notificações no Kore.';

/** O e-mail "Na hora" dos presentes (RN11; Pena): o assunto e o pré-cabeçalho sem valor. */
export function immediateGiftEmail({ context }: { context: GiftEmailContext }): EmailMessage {
  const { gifts } = context;
  const [first] = gifts;
  const one = gifts.length === 1;
  return compose({
    to: context.to,
    subject: one
      ? `${first.name ?? REMOVED_PARTY} informou um presente`
      : `${gifts.length} presentes informados`,
    preheader: 'Confira no seu extrato.',
    blocks: [
      greeting(context.firstName),
      ...(one
        ? [paragraph(`${giftLine({ gift: first })} — confira no seu extrato.`)]
        : [paragraph('Novos presentes foram informados:'), ...giftBlocks(gifts)]),
      { kind: 'button', text: GIFTS_BUTTON, href: context.giftsUrl },
    ],
    footer:
      'Você recebe este e-mail porque escolheu os avisos de presentes informados na hora. Para mudar, abra Configurações › Notificações no Kore.',
    settingsUrl: context.settingsUrl,
  });
}

/** O Resumo diário só com presentes (RN11). */
export function giftDigestEmail({ context }: { context: GiftEmailContext }): EmailMessage {
  // O assunto e a abertura levam o total do dia; a lista, os 50 mais novos (409(1)).
  const count = context.gifts.length + (context.omitted ?? 0);
  const one = count === 1;
  return compose({
    to: context.to,
    subject: `Resumo do dia: ${one ? '1 presente informado' : `${count} presentes informados`}`,
    preheader: 'Os presentes informados hoje.',
    blocks: [
      greeting(context.firstName),
      paragraph(
        one ? 'Hoje, 1 presente foi informado:' : `Hoje, ${count} presentes foram informados:`,
      ),
      ...giftBlocks(context.gifts, context.omitted),
      { kind: 'button', text: GIFTS_BUTTON, href: context.giftsUrl },
    ],
    footer: DIGEST_FOOTER,
    settingsUrl: context.settingsUrl,
  });
}

/** O Resumo diário único com as respostas e os presentes (RN11; decisão 380). */
export function combinedDigestEmail({
  context,
  gifts,
  omitted = 0,
  giftsUrl,
}: {
  context: EmailContext;
  gifts: readonly EmailGift[];
  omitted?: number;
  giftsUrl: string;
}): EmailMessage {
  return compose({
    to: context.to,
    subject: 'Resumo do dia: respostas e presentes',
    preheader: 'As respostas e os presentes informados hoje.',
    blocks: [
      greeting(context.firstName),
      paragraph(digestIntro({ count: context.groups.length })),
      ...context.groups.map((group) => paragraph(groupLine({ group }))),
      paragraph(totalsLine(context.totals)),
      paragraph('Presentes informados hoje:'),
      ...giftBlocks(gifts, omitted),
      { kind: 'button', text: 'Ver a lista de convidados', href: context.guestsUrl },
      { kind: 'button', text: GIFTS_BUTTON, href: giftsUrl },
    ],
    footer: DIGEST_FOOTER,
    settingsUrl: context.settingsUrl,
  });
}

/** "Ana e Marcos" (os textos da cerimonialista; Pena). */
export function coupleLabel({ partnerNames }: { partnerNames: readonly [string, string] }): string {
  return partnerNames.filter((name) => name.length > 0).join(' e ');
}

const groupsPhrase = (count: number) =>
  count === 1 ? '1 grupo respondeu' : `${count} grupos responderam`;

export interface PlannerEmailContext {
  to: string;
  firstName: string | null;
  partnerNames: readonly [string, string];
  /** Os grupos que responderam desde o último e-mail; só a contagem vai no texto. */
  groupCount: number;
  totals: { confirmed: number; declined: number; pending: number };
  /** O detalhe do casamento na Área do cerimonialista. */
  weddingUrl: string;
  settingsUrl: string;
}

/**
 * O e-mail "Na hora" da cerimonialista (Notificações da cerimonialista RN07;
 * Pena): sem nome de convidado nem de grupo, só a contagem e o casal.
 */
export function plannerImmediateEmail({ context }: { context: PlannerEmailContext }): EmailMessage {
  const couple = coupleLabel(context);
  const blocks: EmailBlock[] = [
    { kind: 'paragraph', text: context.firstName ? `Olá, ${context.firstName}.` : 'Olá!' },
    {
      kind: 'paragraph',
      text:
        context.groupCount === 1
          ? `1 grupo respondeu o convite de ${couple}.`
          : `${context.groupCount} grupos responderam o convite de ${couple}.`,
    },
    { kind: 'paragraph', text: totalsLine(context.totals) },
    { kind: 'button', text: 'Abrir o casamento', href: context.weddingUrl },
  ];
  // Sem "Hoje,": o agrupado de 15 minutos pode sair depois da meia-noite
  // (decisão 274(5)). O pré-cabeçalho é o do casal; o rodapé diz "dos seus
  // casamentos", porque a preferência dela vale para todos (decisão 274(3)).
  const footer = `Você recebe este e-mail porque escolheu receber as respostas dos seus casamentos na hora. Para mudar, abra Configurações › Notificações no Kore. ${context.settingsUrl}`;
  return {
    to: context.to,
    subject: oneLine(`${groupsPhrase(context.groupCount)} em ${couple}`),
    text: [
      ...blocks.map((block) =>
        block.kind === 'button' ? `${block.text}: ${block.href ?? ''}` : block.text,
      ),
      SUPPORT_LINE,
      footer,
    ].join('\n\n'),
    html: renderEmailHtml({ preheader: 'Confira as respostas no Kore.', blocks, footer }),
  };
}

/** Um casamento no Resumo agrupado da cerimonialista. */
export interface PlannerDigestBlock {
  partnerNames: readonly [string, string];
  /** Grupos que responderam desde o último e-mail; 0 não aparece. */
  groupCount: number;
  /** O site foi publicado desde o último e-mail. */
  published: boolean;
}

/**
 * O Resumo diário agrupado da cerimonialista (Notificações da cerimonialista
 * RN07; Pena): um e-mail por pessoa por dia, com um bloco por casamento.
 */
export function plannerDigestEmail({
  to,
  firstName,
  blocks: weddings,
  homeUrl,
  settingsUrl,
}: {
  to: string;
  firstName: string | null;
  blocks: readonly PlannerDigestBlock[];
  homeUrl: string;
  settingsUrl: string;
}): EmailMessage {
  const blocks: EmailBlock[] = [
    { kind: 'paragraph', text: firstName ? `Olá, ${firstName}.` : 'Olá!' },
    { kind: 'paragraph', text: 'Hoje, nos seus casamentos:' },
    ...weddings.flatMap((wedding): EmailBlock[] => [
      { kind: 'paragraph', text: coupleLabel(wedding) },
      ...(wedding.groupCount > 0
        ? [{ kind: 'paragraph' as const, text: groupsPhrase(wedding.groupCount) }]
        : []),
      ...(wedding.published ? [{ kind: 'paragraph' as const, text: 'Site publicado' }] : []),
    ]),
    { kind: 'button', text: 'Abrir Meus casamentos', href: homeUrl },
  ];
  const footer = `Você recebe este resumo porque escolheu o resumo diário. Para mudar, abra Configurações › Notificações no Kore. ${settingsUrl}`;
  const count = weddings.length;
  return {
    to,
    subject:
      count === 1
        ? 'Resumo do dia: novidades em 1 casamento'
        : `Resumo do dia: novidades em ${count} casamentos`,
    text: [
      ...blocks.map((block) =>
        block.kind === 'button' ? `${block.text}: ${block.href ?? ''}` : block.text,
      ),
      SUPPORT_LINE,
      footer,
    ].join('\n\n'),
    html: renderEmailHtml({ preheader: 'Respostas e publicações de hoje.', blocks, footer }),
  };
}

/** Os textos da Pena para cada aviso de comissão (decisões 524(5) e 526(4) e (5)). */
function commissionEmailCopy({ content }: { content: CommissionEmailContent }): {
  subject: string;
  preheader: string;
  body: string[];
} {
  const subject = 'Você tem comissão disponível';
  switch (content.kind) {
    case 'payout_minimum':
      return {
        subject: 'Seu saldo chegou ao mínimo do repasse',
        preheader: 'Veja o saldo e o que falta para pedir.',
        body: [
          'Seu saldo disponível chegou ao valor mínimo do repasse.',
          'Antes de pedir, confira em Comissões se falta cadastrar o CPF ou CNPJ e a chave Pix, ou se já há um repasse em andamento.',
        ],
      };
    case 'part':
      return {
        subject,
        preheader: 'As próximas partes aparecem em Comissões.',
        body: [
          `Uma das ${content.total} partes da comissão de ${content.couple} ficou disponível. As outras aparecem em Comissões conforme são liberadas.`,
        ],
      };
    case 'several_with_parts':
      return {
        subject,
        preheader: 'Veja os valores em Comissões.',
        body: [
          'Você tem comissões novas disponíveis. No cartão parcelado, cada comissão é liberada em partes. Veja os valores no Kore.',
        ],
      };
    case 'single_parts':
      return {
        subject,
        preheader: 'Ela já pode entrar no seu próximo repasse.',
        body: ['Uma comissão ficou disponível. Veja o valor no Kore.'],
      };
  }
}

/**
 * "Você tem comissão disponível" (Comissões do indicador RN09; decisão 242;
 * textos da Pena): sem valor, um por rodada (Na hora) ou por dia (Resumo
 * diário). O rodapé segue o dos outros e-mails de preferência.
 */
export function commissionAvailableEmail({
  to,
  firstName,
  mode,
  content,
  commissionsUrl,
  settingsUrl,
}: {
  to: string;
  firstName: string | null;
  mode: 'immediate' | 'daily';
  content: CommissionEmailContent;
  commissionsUrl: string;
  settingsUrl: string;
}): EmailMessage {
  const copy = commissionEmailCopy({ content });
  const blocks: EmailBlock[] = [
    { kind: 'paragraph', text: firstName ? `Olá, ${firstName}.` : 'Olá!' },
    ...copy.body.map((text): EmailBlock => ({ kind: 'paragraph', text })),
    { kind: 'button', text: 'Ver comissões', href: commissionsUrl },
  ];
  const why =
    mode === 'immediate'
      ? 'Você recebe este e-mail porque escolheu receber os avisos de comissão na hora.'
      : 'Você recebe este e-mail porque escolheu o resumo diário.';
  const footer = `${why} Para mudar, abra Configurações › Notificações no Kore. ${settingsUrl}`;
  return {
    to,
    subject: copy.subject,
    text: [
      ...blocks.map((block) =>
        block.kind === 'button' ? `${block.text}: ${block.href ?? ''}` : block.text,
      ),
      SUPPORT_LINE,
      footer,
    ].join('\n\n'),
    html: renderEmailHtml({ preheader: copy.preheader, blocks, footer }),
  };
}
