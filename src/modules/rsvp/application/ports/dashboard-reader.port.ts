import type { DeliveryCounts, ReminderQueue } from '@/modules/rsvp/domain/dashboard';

export interface DashboardStats {
  guestsTotal: number;
  confirmed: number;
  declined: number;
  pending: number;
  adultsConfirmed: number;
  childrenConfirmed: number;
  babiesConfirmed: number;
  partiesPending: number;
  rsvpPercent: number;
}

export interface DashboardWedding {
  status: string;
  slug: string | null;
  timezone: string | null;
  /** AAAA-MM-DD. */
  eventDate: string | null;
  rsvpDeadline: string | null;
  endDate: string | null;
  publishedAt: Date | null;
  appearanceSetAt: Date | null;
}

/** Uma resposta do grupo, como a Atividade recente mostra (só o grupo e os números). */
export interface ActivityGroup {
  partyId: string;
  name: string;
  confirmed: number;
  declined: number;
  at: string;
}

/**
 * Uma linha da Atividade recente (Dashboard RN04): uma notificação do usuário
 * (dono) ou, para a colaboradora até a F6, uma gravação do grupo (R6-3).
 */
export interface ActivityRow {
  source: 'notification' | 'submission';
  id: string;
  /** Grupos distintos (1 na gravação). */
  count: number;
  groups: ActivityGroup[];
  readAt: Date | null;
  at: Date;
}

/** O cartão Presentes (Dashboard RN02; Presentes informados RN12): sem total em R$. */
export interface DashboardGifts {
  /** Os presentes na lista: nem encerrados nem removidos. */
  listed: number;
  /** Os informados ativos: nem desfeitos nem ocultos. */
  declared: number;
  /** `awaiting_confirmation`: sem chave em vigor, a primeira espera o link. */
  keyState: 'none' | 'awaiting_confirmation' | 'active';
}

/** O e-mail de contato trocado pela outra pessoa, enquanto o Cancelar dela vale. */
export interface ContactEmailChange {
  email: string;
  changedAt: Date;
  until: Date;
}

/** As leituras do Dashboard, na transação da requisição (RLS do vínculo). */
export interface DashboardReader {
  wedding({ weddingId }: { weddingId: string }): Promise<DashboardWedding | null>;
  stats({ weddingId }: { weddingId: string }): Promise<DashboardStats>;
  /** Uma consulta agrupada pelos grupos ativos (o índice parcial do status de envio). */
  delivery({ weddingId }: { weddingId: string }): Promise<DeliveryCounts>;
  reminderQueue({ weddingId }: { weddingId: string }): Promise<ReminderQueue>;
  gifts({ weddingId, now }: { weddingId: string; now: Date }): Promise<DashboardGifts>;
  /**
   * Nulo para quem fez a troca e para quem não é pessoa dona nem o Ver como o
   * casal: quem decide é a função do banco (Conta RN05).
   */
  contactEmailChange(input: { weddingId: string; now: Date }): Promise<ContactEmailChange | null>;
  /** As 5 notificações mais recentes do usuário neste casamento, lidas ou não. */
  notifications({
    userId,
    weddingId,
  }: {
    userId: string;
    weddingId: string;
  }): Promise<ActivityRow[]>;
  /** As 5 últimas gravações do grupo (`actor = party`) do casamento. */
  partySubmissions({ weddingId }: { weddingId: string }): Promise<ActivityRow[]>;
}

export const DASHBOARD_READER = Symbol('DashboardReader');
