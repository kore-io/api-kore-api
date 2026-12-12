import type { StaffRole } from '@/modules/backoffice/domain/staff';
import type { AdminWeddingRow, Page } from './admin-weddings.reader.port';

/** Um mês do gráfico (AAAA-MM), no fuso de Brasília. */
export interface MonthPoint {
  month: string;
  value: number;
}

/**
 * A Visão geral (Backoffice - acesso RN04). Os campos de dinheiro só vêm para
 * o Admin (RN02; decisão 69): a Receita do mês, os Repasses pedidos e o
 * gráfico da receita.
 */
export interface AdminOverview {
  /** AAAA-MM do mês corrente, em Brasília. */
  month: string;
  weddingsCreated: number;
  weddingsPublished: number;
  /** Dos criados no mês corrente, os que já publicaram, 0 a 100; nulo sem criados. */
  activationPercent: number | null;
  plannersActive: number;
  plannersNew: number;
  /** A média da taxa de resposta dos casamentos no ar com convidados; nula sem eles. */
  rsvpAveragePercent: number | null;
  openAlerts: number;
  charts: {
    created: MonthPoint[];
    published: MonthPoint[];
    /** Dos criados em cada mês, quantos já publicaram (a Ativação; decisão 374(1)). */
    activated: MonthPoint[];
    revenueCents?: MonthPoint[];
  };
  /** Só para o Admin: sem os juros do cartão e sem cortesia, só pagamentos aplicados. */
  revenue?: { publicationsCents: number; extensionsCents: number };
  payoutsRequested?: { count: number; amountCents: number };
}

export interface AdminSearchReferrer {
  id: string;
  kind: 'planner' | 'seller';
  name: string;
  /** Nulo na conta excluída (Conta RN11 e C15). */
  email: string | null;
  accountDeleted: boolean;
  referralCode: string;
  status: string;
}

/** Uma pessoa do filtro Usuário do Log (decisão 415(3)): sem o papel, que depende da linha. */
export interface AdminLogActorOption {
  userId: string;
  name: string | null;
  /** Nulo na conta excluída. */
  email: string | null;
  accountDeleted: boolean;
}

export interface AdminSearchResult {
  weddings: AdminWeddingRow[];
  referrers: AdminSearchReferrer[];
}

export interface AdminLogQuery {
  action?: string;
  userId?: string;
  weddingId?: string;
  /** Kore (automático): as linhas sem pessoa (decisão 415(3)). */
  actorKind?: 'system';
  from: Date;
  to: Date;
  page: number;
  /** As ações que o papel não lê (decisão 69): nenhuma linha que comece assim. */
  hiddenActionPrefixes?: string[];
}

export interface AdminLogRow {
  id: string;
  createdAt: Date;
  action: string;
  actorKind: string;
  actorUserId: string | null;
  weddingId: string | null;
  supportSessionId: string | null;
  entityType: string | null;
  entityId: string | null;
  data: unknown;
  ipHashShort: string | null;
  /**
   * Quem agiu, para a coluna "Quem (nome e papel)" (decisão 316(11)(c)); nulo
   * no sistema e no convidado. O papel: do staff (`admin`, `support`), no
   * casamento da linha (`owner`, `collaborator`), `event_staff` no que a equipe
   * do evento fez ou, sem vínculo, o do indicador (`planner`, `seller`).
   */
  actor: {
    name: string | null;
    role: AdminLogActorRole | null;
    accountDeleted: boolean;
  } | null;
  /** O casal da linha ("Ana & Marcos"), para a coluna Casamento; nulo sem casamento. */
  coupleNames: string | null;
}

export const ADMIN_LOG_ACTOR_ROLES = [
  'admin',
  'support',
  'owner',
  'collaborator',
  'planner',
  'seller',
  'event_staff',
] as const;
export type AdminLogActorRole = (typeof ADMIN_LOG_ACTOR_ROLES)[number];

export interface AdminAlertRow {
  id: string;
  type: string;
  status: 'open' | 'resolved';
  createdAt: Date;
  weddingId: string | null;
  /** "Ana & Marcos"; nulo sem casamento ou com a lápide. */
  coupleNames: string | null;
  userId: string | null;
  /** A pessoa do alerta de usuário (o nome e o e-mail, para a tela 19). */
  user: { name: string | null; email: string | null; accountDeleted: boolean } | null;
  /** Falso sem casamento: o app não oferece Bloquear num já bloqueado. */
  weddingBlocked: boolean;
  entityType: string;
  entityId: string;
  /** O gravado (ids e valores) mais o que se lê na hora: nomes e códigos (decisão 415(8)). */
  data: unknown;
  resolvedAt: Date | null;
  resolvedByName: string | null;
}

/** As leituras do Backoffice pela conexão do backoffice (decisão 180(5)). */
export interface AdminInsightsReader {
  overview(input: { role: StaffRole; now: Date }): Promise<AdminOverview>;
  search(input: { term: string }): Promise<AdminSearchResult>;
  logs(input: AdminLogQuery): Promise<Page<AdminLogRow>>;
  /** Quem agiu em alguma linha fora dos prefixos escondidos e bate com o termo. */
  logActors(input: {
    term: string;
    hiddenActionPrefixes: string[];
  }): Promise<{ items: AdminLogActorOption[]; total: number }>;
  alerts(input: {
    status: 'open' | 'resolved';
    types: string[];
    page: number;
  }): Promise<Page<AdminAlertRow> & { openCount: number }>;
  /** Resolve o alerta aberto de um dos tipos dados, com o log, numa transação. */
  resolveAlert(input: {
    alertId: string;
    types: string[];
    byUserId: string;
    ipHash: string | null;
    now: Date;
  }): Promise<'resolved' | 'already_resolved' | 'not_found'>;
}

export const ADMIN_INSIGHTS_READER = Symbol('AdminInsightsReader');
