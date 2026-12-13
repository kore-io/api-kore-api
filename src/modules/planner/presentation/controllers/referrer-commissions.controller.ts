import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiProperty,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { ProfileNotOwnedErrorBody } from '@/modules/access/presentation/dto/access-error.dto';
import { toHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import { SnapshotRead } from '@/modules/access/presentation/http/decorators/snapshot-read.decorator';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { ListReferrerCommissions } from '@/modules/planner/application/referrer-commissions.use-case';
import { CommissionPartsResponse } from '@/modules/billing/presentation/dto/commission-parts.dto';
import {
  commissionCoupleNames,
  type CommissionPaymentLine,
  type CommissionRow,
  type WeddingCommissions,
} from '@/modules/planner/domain/commissions';

const STATUSES = ['pending', 'available', 'paid', 'reversed', 'blocked', 'held'] as const;
const BLOCK_REASONS = ['self_referral', 'referrer_blocked', 'admin', 'wedding_blocked'] as const;
const PAYOUT_STATUSES = ['requested', 'held', 'processing', 'paid', 'rejected'] as const;
const REFERRAL_SOURCES = [
  'created_by_planner',
  'created_by_seller',
  'referral_link',
  'invited_before_payment',
  'admin_reassigned',
] as const;

/** A aba e a página (Contrato de API: `view=payment|wedding&page=`). */
export class ReferrerCommissionsQuery {
  @ApiProperty({ enum: ['payment', 'wedding'], required: false, default: 'payment' })
  @IsOptional()
  @IsIn(['payment', 'wedding'])
  view?: 'payment' | 'wedding';

  @ApiProperty({ required: false, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

class CommissionBalancesResponse {
  /** Disponível (sem o que está em repasse). */
  @ApiProperty({ example: 6742 }) availableCents: number;
  /** Aguardando liberação. */
  @ApiProperty({ example: 1740 }) pendingCents: number;
  /** Já recebido. */
  @ApiProperty({ example: 0 }) receivedCents: number;
  /** "(R$ 158,04 em repasse)". */
  @ApiProperty({ example: 0 }) inPayoutCents: number;
  /**
   * "já com o ajuste de −R$ 50,02" no Disponível: a soma dos ajustes sem
   * repasse, os que já estão no `availableCents`; zero sem ajuste (decisão 346(2)).
   */
  @ApiProperty({ example: -5002 }) adjustmentsCents: number;
  /** "em 3 repasses" no Já recebido: quantos repasses já foram pagos (decisão 346(2)). */
  @ApiProperty({ example: 3 }) paidPayouts: number;
  /**
   * "Libera em 09/09" no Aguardando liberação: o dia (AAAA-MM-DD, em
   * America/Sao_Paulo) da comissão pending que libera primeiro; nulo sem
   * nenhuma, e o cartão diz "nada a liberar agora" (decisão 349, acréscimo).
   */
  @ApiProperty({ type: String, format: 'date', nullable: true, example: '2026-09-09' })
  nextReleaseAt: string | null;
  /** Há parcela que passou da previsão sem entrar; ela não entra em `nextReleaseAt` (524(6)). */
  @ApiProperty() late: boolean;
}

/**
 * A comissão de um pagamento, na aba Por pagamento (RN07). Os valores somam as partes, e o
 * `status`, as datas e os motivos são os da parte que mais pede atenção (decisão 524).
 */
class CommissionLineResponse {
  @ApiProperty({ enum: ['commission'] }) kind: 'commission';
  @ApiProperty({ format: 'uuid' }) commissionId: string;
  /** Nulo quando a linha não abre (ela não colabora no casamento) ou o casamento foi apagado. */
  @ApiProperty({ type: String, nullable: true }) weddingId: string | null;
  /** "Ana & Marcos"; nulo no casamento apagado: o app mostra "Casamento apagado" (RN07; B5-8). */
  @ApiProperty({ type: String, nullable: true, example: 'Ana & Marcos' })
  coupleNames: string | null;
  /** O casamento foi expurgado (a lápide): a linha fica e não abre. */
  @ApiProperty() weddingPurged: boolean;
  /** A linha abre o casamento (ela colabora nele). */
  @ApiProperty() clickable: boolean;
  /** Pagamento de origem: Publicação · Extensão. */
  @ApiProperty({ enum: ['publication', 'extension'] }) paymentKind: 'publication' | 'extension';
  /** Valor pago (sem juros). */
  @ApiProperty({ example: 33710 }) baseAmountCents: number;
  @ApiProperty({ example: 6742 }) amountCents: number;
  /** Devolvido, mas a tela não o mostra (decisão 230, D3). */
  @ApiProperty({ example: 20 }) ratePercent: number;
  @ApiProperty({ enum: STATUSES }) status: CommissionRow['status'];
  /** O motivo da Bloqueada; a tela mostra só a legenda, sem o motivo (RN07). */
  @ApiProperty({ enum: BLOCK_REASONS, nullable: true }) blockReason: CommissionRow['blockReason'];
  /**
   * O motivo da Retida (decisões 444(4) e 447(1)): `refund`, reembolso pedido ou já feito;
   * `dispute`, contestação aberta ou perdida. Nulo fora dela e na retenção sem motivo conhecido.
   */
  @ApiProperty({ enum: ['refund', 'dispute'], nullable: true })
  holdReason: CommissionRow['holdReason'];
  /** "3 de 12 recebidas", com o que já liberou e a próxima data (decisão 524). */
  @ApiProperty({ type: CommissionPartsResponse }) parts: CommissionPartsResponse;
  /** "Libera em 09/09"; com parcela atrasada a data já passou: use `parts`. */
  @ApiProperty({ format: 'date-time' }) availableAt: string;
  /** "Paga em dd/mm". */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) paidAt: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

/** Um ajuste, em linha negativa e sem selo, na aba Por pagamento (RN07). */
class AdjustmentLineResponse {
  @ApiProperty({ enum: ['adjustment'] }) kind: 'adjustment';
  @ApiProperty({ format: 'uuid' }) adjustmentId: string;
  /**
   * O casamento da comissão ajustada: "Ana & Marcos"; nulo no ajuste manual do
   * Admin (o app mostra "—") e depois do expurgo (decisão 347(2)).
   */
  @ApiProperty({ type: String, nullable: true, example: 'Ana & Marcos' })
  coupleNames: string | null;
  /** O casamento foi expurgado: o app mostra "Casamento apagado" (320(3)); false no ajuste manual. */
  @ApiProperty() weddingPurged: boolean;
  @ApiProperty({ example: -6742 }) amountCents: number;
  /** refund · chargeback (o estorno da comissão já paga) · manual (o do Admin). */
  @ApiProperty({ enum: ['refund', 'chargeback', 'manual'] }) reason: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  /** O repasse em que o ajuste entrou; nulo: "Desconta no próximo repasse". */
  @ApiProperty({ enum: PAYOUT_STATUSES, nullable: true })
  payoutStatus: (typeof PAYOUT_STATUSES)[number] | null;
}

/** A soma por casal, na aba Por casamento (RN07). */
class WeddingCommissionsResponse {
  @ApiProperty({ type: String, nullable: true }) weddingId: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Ana & Marcos' })
  coupleNames: string | null;
  @ApiProperty() weddingPurged: boolean;
  @ApiProperty() clickable: boolean;
  /**
   * A coluna Origem: como o casamento está atribuído hoje (o `referral_source`
   * do casamento; decisão 346(1)). Nulo sem atribuição.
   */
  @ApiProperty({ enum: REFERRAL_SOURCES, nullable: true, example: 'referral_link' })
  referralSource: (typeof REFERRAL_SOURCES)[number] | null;
  /** A coluna Pagamentos ("1 pagamento"): os pagamentos cujas comissões entram na soma (RN08). */
  @ApiProperty({ example: 2 }) paymentsCount: number;
  /** Disponível: a disponível fora de repasse e os ajustes deste casal sem repasse (decisão 350(12)). */
  @ApiProperty({ example: 6742 }) availableCents: number;
  @ApiProperty({ example: 1740 }) pendingCents: number;
  /** Já recebido: as comissões pagas e os ajustes deste casal num repasse já pago (RN02; decisão 350(12)). */
  @ApiProperty({ example: 0 }) receivedCents: number;
  /**
   * Total: aguardando, disponível (também a que está em repasse) e paga; sem
   * Estornada, Bloqueada e Retida, como a coluna do Link de indicação (RN08);
   * mais todos os ajustes deste casal (decisão 350(12)). O ajuste manual, sem
   * casamento, fica só nos saldos do topo.
   */
  @ApiProperty({ example: 8482 }) totalCents: number;
  /** "Libera em 09/09" · "libera em 02/10 e em 10/10"; vazio, "nada a liberar agora". */
  @ApiProperty({ type: [String], format: 'date-time' }) releaseDates: string[];
  /** Há parcela deste casal que passou da previsão sem entrar; fora de `releaseDates` (524(6)). */
  @ApiProperty() late: boolean;
}

@ApiExtraModels(CommissionLineResponse, AdjustmentLineResponse, WeddingCommissionsResponse)
export class ReferrerCommissionsResponse {
  @ApiProperty({ type: CommissionBalancesResponse }) balances: CommissionBalancesResponse;
  @ApiProperty({ enum: ['payment', 'wedding'] }) view: 'payment' | 'wedding';
  /** Por pagamento: comissões e ajustes; por casamento: as somas por casal. */
  @ApiProperty({
    type: 'array',
    items: {
      oneOf: [
        { $ref: getSchemaPath(CommissionLineResponse) },
        { $ref: getSchemaPath(AdjustmentLineResponse) },
        { $ref: getSchemaPath(WeddingCommissionsResponse) },
      ],
    },
  })
  items: (CommissionLineResponse | AdjustmentLineResponse | WeddingCommissionsResponse)[];
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 50 }) pageSize: number;
  @ApiProperty({ example: 2 }) total: number;
}

const openable = (row: { clickable: boolean; weddingId: string }) =>
  row.clickable ? row.weddingId : null;

function paymentLine(line: CommissionPaymentLine): CommissionLineResponse | AdjustmentLineResponse {
  if (line.kind === 'adjustment')
    return {
      kind: 'adjustment',
      adjustmentId: line.adjustment.id,
      coupleNames: line.commission ? commissionCoupleNames(line.commission.partnerNames) : null,
      weddingPurged: line.commission?.weddingPurged ?? false,
      amountCents: line.adjustment.amountCents,
      reason: line.adjustment.reason,
      createdAt: line.adjustment.createdAt.toISOString(),
      payoutStatus: line.adjustment.payoutStatus,
    };
  const row = line.commission;
  return {
    kind: 'commission',
    commissionId: row.id,
    weddingId: openable(row),
    coupleNames: commissionCoupleNames(row.partnerNames),
    weddingPurged: row.weddingPurged,
    clickable: row.clickable,
    paymentKind: row.paymentKind,
    baseAmountCents: row.baseAmountCents,
    amountCents: row.amountCents,
    ratePercent: row.ratePercent,
    status: row.status,
    blockReason: row.blockReason,
    holdReason: row.holdReason,
    parts: CommissionPartsResponse.from({ parts: row.parts }),
    availableAt: row.availableAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function weddingLine(row: WeddingCommissions): WeddingCommissionsResponse {
  return {
    weddingId: openable(row),
    coupleNames: commissionCoupleNames(row.partnerNames),
    weddingPurged: row.weddingPurged,
    clickable: row.clickable,
    referralSource: row.referralSource,
    paymentsCount: row.paymentsCount,
    availableCents: row.availableCents,
    pendingCents: row.pendingCents,
    receivedCents: row.receivedCents,
    totalCents: row.totalCents,
    releaseDates: row.releaseDates.map((date) => date.toISOString()),
    late: row.late,
  };
}

@ApiTags('planner')
@Controller('me/referrer/commissions')
export class ReferrerCommissionsController {
  constructor(private readonly listCommissions: ListReferrerCommissions) {}

  /** A tela Comissões (Comissões do indicador RN02, RN07 e RN10; Contrato de API). */
  @Get()
  @SnapshotRead()
  @ApiOkResponse({ type: ReferrerCommissionsResponse })
  @ApiErrorResponses(...commonErrors({ session: true, validated: true }), ProfileNotOwnedErrorBody)
  async list(
    @CurrentSession() session: AuthenticatedSession,
    @Query() query: ReferrerCommissionsQuery,
  ): Promise<ReferrerCommissionsResponse> {
    try {
      const view = await this.listCommissions.execute({
        userId: session.userId,
        view: query.view ?? 'payment',
        page: query.page ?? 1,
        now: new Date(),
      });
      const { balances, page, pageSize, total } = view;
      return {
        balances,
        view: view.view,
        items: view.view === 'wedding' ? view.items.map(weddingLine) : view.items.map(paymentLine),
        page,
        pageSize,
        total,
      };
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
