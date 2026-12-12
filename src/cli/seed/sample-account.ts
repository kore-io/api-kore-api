import { SAMPLE_EMAIL_DOMAIN } from './sample-data';

/**
 * Os casos da Conta (DoD: entidade nova entra no seed; a fila do Admin e o W9 dependem
 * deles). Os Dados de exemplo não têm estas pessoas: são propostas, todas inventadas e
 * sem outro papel, para não mexer em nenhum casamento de exemplo. Os ids são fixos porque
 * a lápide apaga o e-mail, a chave natural das outras contas do seed.
 */
const email = (local: string) => `${local}@${SAMPLE_EMAIL_DOMAIN}`;

export const SAMPLE_ACCOUNT_CASES = {
  /** Pediu a exclusão há 2 dias: ainda dá para cancelar. */
  scheduled: {
    id: '0197c8a0-5eed-7000-8000-0000000000c1',
    name: 'Olívia Santana',
    email: email('olivia.santana'),
    requestedDaysAgo: 2,
  },
  /** O acesso saiu há 3 dias; o casamento bloqueado segura a lápide. */
  waitingHold: {
    id: '0197c8a0-5eed-7000-8000-0000000000c2',
    name: 'Mauro Teles',
    email: email('mauro.teles'),
    requestedDaysAgo: 10,
    wedding: {
      slug: 'mauro-e-nina',
      partners: ['Mauro', 'Nina'],
      eventDaysAhead: 200,
      city: 'Campinas',
      state: 'SP',
      blockedDaysAgo: 12,
    },
  },
  /** A conta já excluída. */
  completed: {
    id: '0197c8a0-5eed-7000-8000-0000000000c3',
    name: 'Rosana Freire',
    email: email('rosana.freire'),
    requestedDaysAgo: 30,
  },
  /** Trocou o e-mail há 2 dias: o Cancelar ainda vale. */
  emailChange: {
    id: '0197c8a0-5eed-7000-8000-0000000000c4',
    name: 'Vicente Amaral',
    emails: [email('vicente.amaral'), email('vicente.amaral.novo')],
    changedDaysAgo: 2,
    /** Em local e test o link é fixo; o número conta as trocas já feitas. */
    fixedToken: 'seed-email-change-cancel',
  },
} as const;
