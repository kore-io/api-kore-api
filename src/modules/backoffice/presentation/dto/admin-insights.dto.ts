import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type {
  AdminAlertRow,
  AdminLogRow,
  AdminOverview,
  AdminSearchResult,
} from '@/modules/backoffice/application/ports/admin-insights.reader.port';
import type { Page } from '@/modules/backoffice/application/ports/admin-weddings.reader.port';
import { ALERT_TYPES } from '@/modules/backoffice/application/admin-insights.use-cases';
import { AdminLogActorResponse } from './admin-log-actor.dto';
import { AdminWeddingRowResponse } from './admin-weddings.dto';
import { NotWith } from '@/shared/http/not-with.decorator';
import { NoControlCharacters } from '@/shared/http/no-control-characters.decorator';

class MonthPointResponse {
  @ApiProperty({ example: '2026-11' }) month: string;
  value: number;
}

class OverviewChartsResponse {
  @ApiProperty({ type: [MonthPointResponse] }) created: MonthPointResponse[];
  @ApiProperty({ type: [MonthPointResponse] }) published: MonthPointResponse[];
  /** Dos criados em cada mês, quantos já publicaram: a Ativação é activated ÷ created. */
  @ApiProperty({ type: [MonthPointResponse] }) activated: MonthPointResponse[];
  /** Só para o Admin. */
  @ApiProperty({ type: [MonthPointResponse], required: false }) revenueCents?: MonthPointResponse[];
}

class OverviewRevenueResponse {
  publicationsCents: number;
  extensionsCents: number;
}

class OverviewPayoutsResponse {
  count: number;
  amountCents: number;
}

/** A Visão geral (RN04); o dinheiro só para o Admin (RN02): o suporte não recebe os campos. */
export class AdminOverviewResponse {
  @ApiProperty({ example: '2026-11' }) month: string;
  weddingsCreated: number;
  weddingsPublished: number;
  /** Dos casamentos criados no mês corrente, os que já publicaram (0 a 100). */
  @ApiProperty({ type: Number, nullable: true }) activationPercent: number | null;
  plannersActive: number;
  plannersNew: number;
  @ApiProperty({ type: Number, nullable: true }) rsvpAveragePercent: number | null;
  openAlerts: number;
  @ApiProperty({ type: OverviewChartsResponse }) charts: OverviewChartsResponse;
  @ApiProperty({ type: OverviewRevenueResponse, required: false })
  revenue?: OverviewRevenueResponse;
  @ApiProperty({ type: OverviewPayoutsResponse, required: false })
  payoutsRequested?: OverviewPayoutsResponse;

  static from({ overview }: { overview: AdminOverview }): AdminOverviewResponse {
    return { ...overview };
  }
}

export class AdminSearchQuery {
  /** Casal, slug, e-mail, cerimonialista ou código de indicação. */
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @NoControlCharacters()
  q: string;
}

class AdminSearchReferrerResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['planner', 'seller'] }) kind: 'planner' | 'seller';
  name: string;
  @ApiProperty({ type: String, nullable: true }) email: string | null;
  @ApiProperty({ description: 'A conta foi excluída: sem e-mail nem nome (Conta RN11).' })
  accountDeleted: boolean;
  referralCode: string;
  @ApiProperty({ enum: ['active', 'blocked', 'inactive'] }) status: string;
}

export class AdminSearchResponse {
  @ApiProperty({ type: [AdminWeddingRowResponse] }) weddings: AdminWeddingRowResponse[];
  @ApiProperty({ type: [AdminSearchReferrerResponse] }) referrers: AdminSearchReferrerResponse[];

  static from({ result }: { result: AdminSearchResult }): AdminSearchResponse {
    return { weddings: result.weddings, referrers: result.referrers };
  }
}

class PageQuery {
  @ApiProperty({ required: false, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

/** O Log da aplicação (RN11): sem período, os últimos 30 dias. */
export class AdminLogsQuery extends PageQuery {
  @ApiProperty({ required: false, example: 'wedding.blocked' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @NoControlCharacters()
  action?: string;

  @ApiProperty({ required: false, format: 'uuid' }) @IsOptional() @IsUUID() userId?: string;
  @ApiProperty({ required: false, format: 'uuid' }) @IsOptional() @IsUUID() weddingId?: string;

  /** Kore (automático): só as linhas do sistema. Não combina com `userId`. */
  @ApiProperty({ required: false, enum: ['system'] })
  @IsOptional()
  @IsIn(['system'])
  @NotWith('userId')
  actorKind?: 'system';

  @ApiProperty({ required: false, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @ApiProperty({ required: false, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}

/** O filtro Usuário do Log (decisão 415(3)): o termo nas regras da busca (RN03). */
export class AdminLogActorsQuery {
  /** Nome ou e-mail de quem agiu. */
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @NoControlCharacters()
  q: string;
}

class AdminLogActorOptionResponse {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, nullable: true }) email: string | null;
  @ApiProperty({ description: 'A conta foi excluída: sem e-mail nem nome (Conta RN11).' })
  accountDeleted: boolean;
}

export class AdminLogActorsResponse {
  @ApiProperty({ type: [AdminLogActorOptionResponse] }) items: AdminLogActorOptionResponse[];
  /** Quantas pessoas batem; `items` traz até 25. */
  total: number;
}

class AdminLogRowResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  action: string;
  @ApiProperty({ enum: ['user', 'party', 'admin', 'system'] }) actorKind: string;
  @ApiProperty({ type: String, nullable: true }) actorUserId: string | null;
  @ApiProperty({ type: String, nullable: true }) weddingId: string | null;
  @ApiProperty({ type: String, nullable: true }) supportSessionId: string | null;
  @ApiProperty({ type: String, nullable: true }) entityType: string | null;
  @ApiProperty({ type: String, nullable: true }) entityId: string | null;
  /** Para o suporte, sem os valores em centavos (RN02). */
  @ApiProperty({ type: Object, nullable: true }) data: unknown;
  /** O hash do IP, curto; nunca o IP. */
  @ApiProperty({ type: String, nullable: true }) ipHashShort: string | null;
  /** Nulo no sistema e no convidado (sem `actorUserId`). */
  @ApiProperty({ type: AdminLogActorResponse, nullable: true }) actor: AdminLogActorResponse | null;
  /** "Ana & Marcos", para a coluna Casamento; nulo sem casamento ou depois do expurgo. */
  @ApiProperty({ type: String, nullable: true, example: 'Ana & Marcos' }) coupleNames:
    string | null;
}

export class AdminLogsResponse {
  @ApiProperty({ type: [AdminLogRowResponse] }) items: AdminLogRowResponse[];
  page: number;
  pageSize: number;
  total: number;

  static from({ page }: { page: Page<AdminLogRow> }): AdminLogsResponse {
    return {
      ...page,
      items: page.items.map((item) => ({ ...item, createdAt: item.createdAt.toISOString() })),
    };
  }
}

export class AdminAlertsQuery extends PageQuery {
  @ApiProperty({ enum: ['open', 'resolved'], required: false, default: 'open' })
  @IsOptional()
  @IsIn(['open', 'resolved'])
  status?: 'open' | 'resolved';
}

class AdminAlertUserResponse {
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, nullable: true }) email: string | null;
  @ApiProperty({ description: 'A conta foi excluída (Conta RN11).' }) accountDeleted: boolean;
}

class AdminAlertResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ALERT_TYPES }) type: string;
  @ApiProperty({ enum: ['open', 'resolved'] }) status: 'open' | 'resolved';
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) weddingId: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Ana & Marcos' }) coupleNames:
    string | null;
  @ApiProperty({ type: String, nullable: true }) userId: string | null;
  /** A pessoa do alerta de usuário; no `data_subject_deadline`, a do pedido. */
  @ApiProperty({ type: AdminAlertUserResponse, nullable: true })
  user: AdminAlertUserResponse | null;
  /** Falso sem casamento. */
  weddingBlocked: boolean;
  entityType: string;
  entityId: string;
  /**
   * O detalhe do tipo; o app monta o texto (RN12). Resolvidos na leitura
   * (decisão 415(8)), nulos quando não há de onde ler: `payout_failed`
   * `amountCents` e `referrerName`; `manual_adjustment` `referrerName` e
   * `adminName`; `pix_key_churn` `referrerId` e `referrerName` (o indicador que
   * trocou a chave; decisão 441(1)); `access_email_changed`, `access_email_unlocked` e
   * `data_subject_request_by_admin` `byName` (quem da equipe agiu);
   * `organization_without_owner` `organizationName` (decisão 486);
   * `webhook_failure` `shortCode` (número); `installment_late`, um por
   * parcela, `paymentId`, `shortCode`, `installment` de `installments` e `expectedOn`
   * (AAAA-MM-DD; decisões 524(6) e 527); `pix_key_shared` com `source`
   * `wedding` `otherCoupleNames`, o outro casal (decisão 437(4); nulo no
   * casamento expurgado ou que não existe; com `source` `referrer`, sem o campo).
   */
  @ApiProperty({ type: Object, nullable: true }) data: unknown;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) resolvedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) resolvedByName: string | null;
}

/** Os alertas do papel (RN12): os de dinheiro só para o Admin. `openCount` é o contador da Topbar. */
export class AdminAlertsResponse {
  @ApiProperty({ type: [AdminAlertResponse] }) items: AdminAlertResponse[];
  page: number;
  pageSize: number;
  total: number;
  openCount: number;

  static from({
    page,
  }: {
    page: Page<AdminAlertRow> & { openCount: number };
  }): AdminAlertsResponse {
    return {
      ...page,
      items: page.items.map((item) => ({
        ...item,
        createdAt: item.createdAt.toISOString(),
        resolvedAt: item.resolvedAt?.toISOString() ?? null,
      })),
    };
  }
}

export class AdminAlertResolvedResponse {
  @ApiProperty({ enum: ['resolved'] }) status: 'resolved';
}
