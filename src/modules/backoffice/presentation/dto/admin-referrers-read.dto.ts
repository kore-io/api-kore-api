import { CommissionPartsResponse } from '@/modules/billing/presentation/dto/commission-parts.dto';
import {
  DATA_SUBJECT_STATES,
  type DataSubjectState,
} from '@/modules/backoffice/domain/data-subject-request';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import {
  ADMIN_REFERRER_KINDS,
  ADMIN_REFERRER_STATUSES,
  type AdminReferrerKind,
  type AdminReferrerPayout,
  type AdminReferrerRow,
  type AdminReferrerStatementEntry,
  type AdminReferrerStatus,
} from '@/modules/backoffice/application/ports/admin-referrers.reader.port';
import type { Page } from '@/modules/backoffice/application/ports/admin-weddings.reader.port';
import {
  ADMIN_REFERRER_TABS,
  type AdminReferrerDetail,
  type AdminReferrerTab,
} from '@/modules/backoffice/application/admin-referrers.use-cases';
import { AdminWeddingRowResponse } from './admin-weddings.dto';
import { NoControlCharacters } from '@/shared/http/no-control-characters.decorator';

class PageQuery {
  /** A página, a partir de 1. */
  @ApiProperty({ required: false, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

/** A lista de Cerimonialistas (Backoffice - cobrança RN08; Penpot 11). */
export class AdminReferrersQuery extends PageQuery {
  /** Só `planner` no lançamento (os vendedores ficam fora; decisão 230, D17). */
  @ApiProperty({ enum: ADMIN_REFERRER_KINDS, required: false, default: 'planner' })
  @IsOptional()
  @IsIn(ADMIN_REFERRER_KINDS)
  kind?: AdminReferrerKind;

  @ApiProperty({ enum: ADMIN_REFERRER_STATUSES, required: false })
  @IsOptional()
  @IsIn(ADMIN_REFERRER_STATUSES)
  status?: AdminReferrerStatus;

  /** Com (true) ou sem (false) um repasse solicitado (o retido não conta; decisão 273(2)); só o Admin (decisão 69). */
  @ApiProperty({ enum: ['true', 'false'], required: false })
  @IsOptional()
  @IsIn(['true', 'false'])
  hasPayout?: 'true' | 'false';

  /** Uma das cidades do perfil, sem diferenciar maiúsculas. */
  @ApiProperty({ required: false, example: 'Campinas' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @NoControlCharacters()
  city?: string;

  /** Um trecho do nome ou do e-mail, sem diferenciar acento e maiúsculas (decisão 388). */
  @ApiProperty({ required: false, minLength: 2, maxLength: 100, example: 'juliana' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @NoControlCharacters()
  q?: string;
}

/** As abas do detalhe (RN08): Casamentos · Comissões · Repasses (só Admin). */
export class AdminReferrerQuery extends PageQuery {
  @ApiProperty({ enum: ADMIN_REFERRER_TABS, required: false, default: 'weddings' })
  @IsOptional()
  @IsIn(ADMIN_REFERRER_TABS)
  tab?: AdminReferrerTab;
}

class AdminReferrerBalancesResponse {
  /** Comissão disponível (com os ajustes fora de repasse). */
  @ApiProperty({ example: 0 }) availableCents: number;
  /** Aguardando liberação. */
  @ApiProperty({ example: 1740 }) pendingCents: number;
  /** Já recebido. */
  @ApiProperty({ example: 6742 }) receivedCents: number;
  /**
   * "(R$ 158,04 em repasse)": num repasse solicitado, retido ou em
   * processamento. O servidor omite para o suporte (decisões 69 e 423(1)).
   */
  @ApiProperty({ example: 15804, required: false }) inPayoutCents?: number;
}

export class AdminReferrerRowResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ADMIN_REFERRER_KINDS }) kind: AdminReferrerKind;
  @ApiProperty({ example: 'Juliana Prado' }) name: string;
  @ApiProperty({ type: String, nullable: true, example: 'Prado Assessoria' })
  creditName: string | null;
  @ApiProperty({ type: String, nullable: true }) email: string | null;
  @ApiProperty({ description: 'A conta foi excluída: sem e-mail nem nome (Conta RN11).' })
  accountDeleted: boolean;
  @ApiProperty({ type: [String], example: ['Campinas', 'Valinhos'] }) cities: string[];
  @ApiProperty({ enum: ADMIN_REFERRER_STATUSES }) status: AdminReferrerStatus;
  /** Casais trazidos (sem os casamentos apagados). */
  @ApiProperty({ example: 4 }) couplesCount: number;
  @ApiProperty({ type: AdminReferrerBalancesResponse }) balances: AdminReferrerBalancesResponse;
  /** A tag "Repasse pedido"; o servidor omite para o suporte (decisão 69). */
  @ApiProperty({ required: false }) payoutRequested?: boolean;

  static from({ row }: { row: AdminReferrerRow }): AdminReferrerRowResponse {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      creditName: row.creditName,
      email: row.email,
      accountDeleted: row.accountDeleted,
      cities: [...row.cities],
      status: row.status,
      couplesCount: row.couplesCount,
      balances: { ...row.balances },
      ...(row.payoutRequested !== undefined ? { payoutRequested: row.payoutRequested } : {}),
    };
  }
}

export class AdminReferrersResponse {
  @ApiProperty({ type: [AdminReferrerRowResponse] }) items: AdminReferrerRowResponse[];
  page: number;
  pageSize: number;
  total: number;

  static from({ page }: { page: Page<AdminReferrerRow> }): AdminReferrersResponse {
    return { ...page, items: page.items.map((row) => AdminReferrerRowResponse.from({ row })) };
  }
}

class AdminReferrerBlockedByResponse {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
}

class AdminReferrerBlockResponse {
  @ApiProperty({ format: 'date-time' }) blockedAt: string;
  @ApiProperty({ type: AdminReferrerBlockedByResponse, nullable: true })
  blockedBy: AdminReferrerBlockedByResponse | null;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
}

/** A troca do e-mail de quem não consegue entrar (Conta RN07). */
class AdminReferrerAccessEmailChangeResponse {
  /** Falso sem CPF ou CNPJ cadastrado: não dá para conferir nem trocar. */
  taxIdCheck: boolean;
  /** As 3 conferências erradas em 24 h travam a troca até aqui (o Admin libera). */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lockedUntil: string | null;
  /** Até aqui a troca é só do Admin: a 2ª em 7 dias ou um Cancelar ainda valendo. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) adminOnlyUntil: string | null;
}

/** O repasse de encerramento de quem saiu (Conta RN15), só para o Admin. */
class AdminReferrerClosingResponse {
  /** `waiting_installments`: espera a última parcela do cartão, sem ou depois do primeiro repasse (524(4)). */
  @ApiProperty({
    enum: [
      'waiting_commissions',
      'waiting_installments',
      'checking',
      'no_pix_key',
      'created',
      'paid',
    ],
  })
  state:
    'waiting_commissions' | 'waiting_installments' | 'checking' | 'no_pix_key' | 'created' | 'paid';
  /** Em `checking`: outro repasse aberto ou a chave pedida na janela de uma troca de e-mail. */
  @ApiProperty({
    type: String,
    enum: ['open_payout', 'recent_pix_key', 'rejected_payout'],
    nullable: true,
  })
  reason: 'open_payout' | 'recent_pix_key' | 'rejected_payout' | null;
  /** O saldo guardado, em centavos. */
  balanceCents: number;
  /** Já houve repasse de encerramento pago (524(4)). */
  firstPayoutPaid: boolean;
  /** Só em `waiting_installments`: a previsão da última parcela; nula com parcela atrasada. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expectedDate: string | null;
  @ApiProperty({ format: 'date-time' }) since: string;
  /** Parado há 30 dias: desde quando. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) stalledSince: string | null;
}

class AdminReferrerHeaderResponse extends AdminReferrerRowResponse {
  /** A conta da pessoa indicadora. */
  @ApiProperty({ format: 'uuid' }) userId: string;
  /** O estado do pedido de exclusão da conta, sem os dados do pedido (Conta RN19). */
  @ApiProperty({ enum: [...DATA_SUBJECT_STATES], nullable: true })
  deletionState: DataSubjectState | null;
  @ApiProperty({ type: AdminReferrerAccessEmailChangeResponse })
  accessEmailChange: AdminReferrerAccessEmailChangeResponse;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  /** "20% · padrão das Configurações" (decisão 75). */
  @ApiProperty({ example: 20 }) ratePercent: number;
  /** A cerimonialista segue sempre o padrão das Configurações. */
  rateIsDefault: boolean;
  @ApiProperty({ enum: ['cpf', 'cnpj'], nullable: true }) taxIdType: 'cpf' | 'cnpj' | null;
  @ApiProperty({ type: String, nullable: true, example: '***.456.789-**' })
  taxIdMasked: string | null;
  /** A chave Pix vigente, mascarada; o servidor omite para o suporte (decisão 69). */
  @ApiProperty({ type: String, nullable: true, required: false, example: 'jul***@prado.com.br' })
  pixKeyMasked?: string | null;
  /** O encerramento de quem saiu; nulo se não está em encerramento. Omitido para o suporte. */
  @ApiProperty({ type: AdminReferrerClosingResponse, nullable: true, required: false })
  closing?: AdminReferrerClosingResponse | null;
  @ApiProperty({ type: AdminReferrerBlockResponse, nullable: true })
  block: AdminReferrerBlockResponse | null;
}

class AdminReferrerCreatedByResponse {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
}

/**
 * Uma linha do extrato: `commission` (a comissão de um pagamento, com as partes somadas) ou
 * `adjustment` (o "Ajuste manual" e os ajustes do estorno da comissão paga).
 * Os campos de um tipo vêm nulos no outro.
 */
class AdminReferrerStatementEntryResponse {
  @ApiProperty({ enum: ['commission', 'adjustment'] }) kind: 'commission' | 'adjustment';
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  /** Positivo ou negativo (o ajuste). */
  @ApiProperty({ example: 7322 }) amountCents: number;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) payoutId: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) weddingId: string | null;
  /** "Ana & Marcos"; nulo com o casamento apagado ou no ajuste. */
  @ApiProperty({ type: String, nullable: true }) coupleNames: string | null;
  @ApiProperty({ enum: ['publication', 'extension'], nullable: true })
  paymentKind: 'publication' | 'extension' | null;
  /** Os meses que o pagamento cobre ("Extensão (3 meses)"). */
  @ApiProperty({ type: Number, nullable: true }) monthsCovered: number | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) paymentId: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'P-0431' }) paymentCode: string | null;
  /** O estado atual do casamento: o Dialog avisa antes do pedido (decisão 423(12)). */
  @ApiProperty({ type: Boolean, nullable: true }) weddingBlocked: boolean | null;
  /** O pago sem os juros do cartão. */
  @ApiProperty({ type: Number, nullable: true }) baseAmountCents: number | null;
  @ApiProperty({ type: Number, nullable: true }) ratePercent: number | null;
  @ApiProperty({
    enum: ['pending', 'available', 'paid', 'reversed', 'blocked', 'held'],
    nullable: true,
  })
  status: string | null;
  @ApiProperty({
    enum: ['self_referral', 'referrer_blocked', 'admin', 'wedding_blocked'],
    nullable: true,
  })
  blockReason: string | null;
  /** As partes, uma por parcela do cartão (decisão 524); nulo no ajuste. */
  @ApiProperty({ type: CommissionPartsResponse, nullable: true })
  parts: CommissionPartsResponse | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) availableAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) paidAt: string | null;
  /** O motivo do ajuste: `manual` é o "Ajuste manual". */
  @ApiProperty({ enum: ['refund', 'chargeback', 'manual'], nullable: true })
  adjustmentReason: 'refund' | 'chargeback' | 'manual' | null;
  /** O motivo escrito pelo Admin. */
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) commissionId: string | null;
  @ApiProperty({ type: AdminReferrerCreatedByResponse, nullable: true })
  createdBy: AdminReferrerCreatedByResponse | null;

  static from({
    entry,
  }: {
    entry: AdminReferrerStatementEntry;
  }): AdminReferrerStatementEntryResponse {
    const common = {
      kind: entry.kind,
      id: entry.id,
      createdAt: entry.createdAt.toISOString(),
      amountCents: entry.amountCents,
      payoutId: entry.payoutId,
    };
    if (entry.kind === 'commission')
      return {
        ...common,
        weddingId: entry.weddingId,
        coupleNames: entry.coupleNames,
        paymentKind: entry.paymentKind,
        monthsCovered: entry.monthsCovered,
        paymentId: entry.paymentId,
        paymentCode: entry.paymentCode,
        weddingBlocked: entry.weddingBlocked,
        baseAmountCents: entry.baseAmountCents,
        ratePercent: entry.ratePercent,
        status: entry.status,
        blockReason: entry.blockReason,
        parts: CommissionPartsResponse.from({ parts: entry.parts }),
        availableAt: entry.availableAt.toISOString(),
        paidAt: entry.paidAt?.toISOString() ?? null,
        adjustmentReason: null,
        note: null,
        commissionId: null,
        createdBy: null,
      };
    return {
      ...common,
      weddingId: null,
      coupleNames: null,
      paymentKind: null,
      monthsCovered: null,
      paymentId: null,
      paymentCode: null,
      weddingBlocked: null,
      baseAmountCents: null,
      ratePercent: null,
      status: null,
      blockReason: null,
      parts: null,
      availableAt: null,
      paidAt: null,
      adjustmentReason: entry.reason,
      note: entry.note,
      commissionId: entry.commissionId,
      createdBy: entry.createdBy,
    };
  }
}

class AdminReferrerPayoutResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['requested', 'held', 'processing', 'paid', 'rejected'] })
  status: AdminReferrerPayout['status'];
  @ApiProperty({
    enum: ['refund', 'pix_key_change', 'referrer_blocked', 'dispute', 'commission_blocked'],
    nullable: true,
  })
  holdReason: string | null;
  /** O repasse de encerramento, criado pela API para a conta excluída (Conta RN15). */
  closing: boolean;
  @ApiProperty({ example: 15804 }) amountCents: number;
  @ApiProperty({ example: 'jul***@prado.com.br' }) pixKeyMasked: string;
  /** Nulo até o Pix de saída do Asaas (424(1)). */
  @ApiProperty({ type: String, nullable: true }) receiptUrl: string | null;
  @ApiProperty({ format: 'date-time' }) requestedAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) processingAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) paidAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) rejectedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) rejectReason: string | null;
}

class AdminReferrerPixKeyResponse {
  @ApiProperty({ example: 'jul***@prado.com.br' }) pixKeyMasked: string;
  @ApiProperty({ enum: ['cpf', 'cnpj', 'email', 'phone', 'random'] }) pixKeyType: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) activeFrom: string | null;
  /** Nulo na que vale hoje. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) replacedAt: string | null;
}

class AdminReferrerWeddingsPage {
  @ApiProperty({ type: [AdminWeddingRowResponse] }) items: AdminWeddingRowResponse[];
  page: number;
  pageSize: number;
  total: number;
}

class AdminReferrerStatementPage {
  @ApiProperty({ type: [AdminReferrerStatementEntryResponse] })
  items: AdminReferrerStatementEntryResponse[];
  page: number;
  pageSize: number;
  total: number;
}

class AdminReferrerPayoutsPage {
  @ApiProperty({ type: [AdminReferrerPayoutResponse] }) items: AdminReferrerPayoutResponse[];
  page: number;
  pageSize: number;
  total: number;
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

/** O detalhe: o cabeçalho e a aba pedida (só uma das três vem). */
export class AdminReferrerDetailResponse {
  @ApiProperty({ enum: ADMIN_REFERRER_TABS }) tab: AdminReferrerTab;
  @ApiProperty({ type: AdminReferrerHeaderResponse }) referrer: AdminReferrerHeaderResponse;
  @ApiProperty({ type: AdminReferrerWeddingsPage, required: false })
  weddings?: AdminReferrerWeddingsPage;
  /** O extrato da aba Comissões. */
  @ApiProperty({ type: AdminReferrerStatementPage, required: false })
  statement?: AdminReferrerStatementPage;
  @ApiProperty({ type: AdminReferrerPayoutsPage, required: false })
  payouts?: AdminReferrerPayoutsPage;
  /** Na aba Repasses: as chaves que já valeram (424(5)). */
  @ApiProperty({ type: [AdminReferrerPixKeyResponse], required: false })
  pixKeyHistory?: AdminReferrerPixKeyResponse[];

  static from({ detail }: { detail: AdminReferrerDetail }): AdminReferrerDetailResponse {
    const { referrer } = detail;
    const header: AdminReferrerHeaderResponse = {
      ...AdminReferrerRowResponse.from({ row: referrer }),
      userId: referrer.userId,
      deletionState: referrer.deletionState,
      accessEmailChange: {
        taxIdCheck: referrer.accessEmailChange.taxIdCheck,
        lockedUntil: iso(referrer.accessEmailChange.lockedUntil),
        adminOnlyUntil: iso(referrer.accessEmailChange.adminOnlyUntil),
      },
      createdAt: referrer.createdAt.toISOString(),
      ratePercent: referrer.ratePercent,
      rateIsDefault: referrer.rateIsDefault,
      taxIdType: referrer.taxIdType,
      taxIdMasked: referrer.taxIdMasked,
      ...(referrer.pixKeyMasked !== undefined ? { pixKeyMasked: referrer.pixKeyMasked } : {}),
      ...(referrer.closing !== undefined
        ? {
            closing: referrer.closing
              ? {
                  ...referrer.closing,
                  expectedDate: iso(referrer.closing.expectedDate),
                  since: referrer.closing.since.toISOString(),
                  stalledSince: iso(referrer.closing.stalledSince),
                }
              : null,
          }
        : {}),
      block: referrer.block
        ? {
            blockedAt: referrer.block.blockedAt.toISOString(),
            blockedBy: referrer.block.blockedBy,
            reason: referrer.block.reason,
          }
        : null,
    };
    switch (detail.tab) {
      case 'weddings':
        return {
          tab: detail.tab,
          referrer: header,
          weddings: {
            ...detail.weddings,
            items: detail.weddings.items.map((row) => AdminWeddingRowResponse.from({ row })),
          },
        };
      case 'commissions':
        return {
          tab: detail.tab,
          referrer: header,
          statement: {
            ...detail.statement,
            items: detail.statement.items.map((entry) =>
              AdminReferrerStatementEntryResponse.from({ entry }),
            ),
          },
        };
      case 'payouts':
        return {
          tab: detail.tab,
          referrer: header,
          payouts: {
            ...detail.payouts,
            items: detail.payouts.items.map((payout) => ({
              ...payout,
              requestedAt: payout.requestedAt.toISOString(),
              processingAt: iso(payout.processingAt),
              paidAt: iso(payout.paidAt),
              rejectedAt: iso(payout.rejectedAt),
            })),
          },
          pixKeyHistory: detail.pixKeyHistory.map((key) => ({
            ...key,
            activeFrom: iso(key.activeFrom),
            replacedAt: iso(key.replacedAt),
          })),
        };
    }
  }
}
