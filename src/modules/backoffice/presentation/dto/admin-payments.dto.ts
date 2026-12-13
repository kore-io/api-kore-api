import { CommissionPartsResponse } from '@/modules/billing/presentation/dto/commission-parts.dto';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsDate, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  ADMIN_PAYMENT_STATUSES,
  type AdminPaymentRow,
  type AdminPaymentStatus,
} from '@/modules/backoffice/application/ports/admin-payments.reader.port';
import type { AdminPaymentDetailView } from '@/modules/backoffice/application/admin-payments.use-cases';
import type { Page } from '@/modules/backoffice/application/ports/admin-weddings.reader.port';
import {
  REFUND_RECEIPT_CONTENT_TYPES,
  REFUND_RECEIPT_MAX_BYTES,
  type RefundReceiptContentType,
} from '@/modules/billing/domain/refunds/refund-receipt';
import { AdminReasonBody } from './admin-weddings.dto';
import { RefundBlockResponse } from './refund-block.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const iso = (value: Date | null) => value?.toISOString() ?? null;

export class AdminPaymentsQuery {
  @ApiProperty({ enum: ADMIN_PAYMENT_STATUSES, required: false })
  @IsOptional()
  @IsIn(ADMIN_PAYMENT_STATUSES)
  status?: AdminPaymentStatus;

  @ApiProperty({ enum: ['publication', 'extension'], required: false })
  @IsOptional()
  @IsIn(['publication', 'extension'])
  kind?: 'publication' | 'extension';

  @ApiProperty({ enum: ['pix', 'card'], required: false })
  @IsOptional()
  @IsIn(['pix', 'card'])
  method?: 'pix' | 'card';

  /**
   * O período, pela data do pagamento (ou da criação, sem pagamento), com as
   * duas pontas dentro; a lista vem ordenada pela mesma data, da mais nova.
   */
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

  @ApiProperty({ required: false, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

/** O período do CSV (RN07). */
export class AdminPaymentsExportQuery {
  @ApiProperty({ format: 'date-time' }) @Type(() => Date) @IsDate() from: Date;
  @ApiProperty({ format: 'date-time' }) @Type(() => Date) @IsDate() to: Date;
}

/** Reembolsar (RN05) e Tentar o estorno de novo (RN11): o motivo é opcional e vai ao log. */
export class AdminRefundBody {
  @ApiProperty({ required: false, maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** Registrar reembolso feito por fora (RN11): o motivo e o comprovante, obrigatórios. */
export class ManualRefundBody extends AdminReasonBody {
  /** A chave do comprovante enviado (o `receiptKey` do envio; decisão 259(1)). */
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MaxLength(200)
  receipt: string;
}

/** Estender como cortesia (RN06): os meses e o motivo. */
export class CourtesyBody extends AdminReasonBody {
  @ApiProperty({ minimum: 1, maximum: 12 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  months: number;
}

export class AdminPaymentRowResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'P-0431' }) code: string;
  @ApiProperty({ format: 'uuid' }) weddingId: string;
  @ApiProperty({ type: String, nullable: true }) coupleNames: string | null;
  @ApiProperty({ enum: ['publication', 'extension'] }) kind: string;
  amountCents: number;
  @ApiProperty({ enum: ['pix', 'card'] }) method: string;
  @ApiProperty({
    enum: ['pending', 'paid', 'failed', 'canceled', 'refund_requested', 'refunded', 'disputed'],
  })
  status: string;
  /** Pago e não aplicado: o pagamento sem destino, com o estorno automático. */
  applied: boolean;
  @ApiProperty({ type: String, nullable: true }) refundOrigin: string | null;
  installments: number;
  /** Os meses que o pagamento cobre ("Extensão (3 meses)"). */
  monthsCovered: number;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) paidAt: string | null;

  static from({ row }: { row: AdminPaymentRow }): AdminPaymentRowResponse {
    return { ...row, createdAt: row.createdAt.toISOString(), paidAt: iso(row.paidAt) };
  }
}

export class AdminPaymentsResponse {
  @ApiProperty({ type: [AdminPaymentRowResponse] }) items: AdminPaymentRowResponse[];
  page: number;
  pageSize: number;
  total: number;

  static from({ page }: { page: Page<AdminPaymentRow> }): AdminPaymentsResponse {
    return { ...page, items: page.items.map((row) => AdminPaymentRowResponse.from({ row })) };
  }
}

class AdminPaymentReferrerResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  name: string;
  /** A conta foi excluída (Conta RN11). */
  @ApiProperty() accountDeleted: boolean;
}

class AdminPaymentCommissionResponse {
  amountCents: number;
  /** O Admin vê o percentual (RN04). */
  ratePercent: number;
  status: string;
  /** As partes, uma por parcela do cartão (decisão 524). */
  @ApiProperty({ type: CommissionPartsResponse }) parts: CommissionPartsResponse;
}

class AdminPaymentRefundResponse {
  @ApiProperty({ type: String, nullable: true }) origin: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) requestedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
  attempts: number;
  @ApiProperty({ type: String, nullable: true }) lastError: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) failedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) refundedAt: string | null;
  outsideGateway: boolean;
}

class AdminPaymentDisputeResponse {
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) disputedAt: string | null;
  /** O último dia para a defesa no Asaas, em data; o app monta a frase (decisão 419(12)). */
  @ApiProperty({ type: String, format: 'date', nullable: true, example: '2026-11-16' })
  deadline: string | null;
}

class RefundPreviewItemResponse {
  @ApiProperty({ example: 'P-0431' }) code: string;
  @ApiProperty({ enum: ['publication', 'extension'] }) kind: string;
  monthsCovered: number;
  @ApiProperty({ enum: ['pix', 'card'] }) method: string;
  amountCents: number;
}

class RefundPreviewCommissionResponse {
  referrerName: string;
  /** A conta foi excluída (Conta RN11). */
  @ApiProperty() referrerNameAccountDeleted: boolean;
  totalCents: number;
  /** O que já saiu num repasse (pago ou em processamento) e vira ajuste negativo. */
  paidCents: number;
}

class RefundPreviewResponse {
  /** O que volta a quem pagou: o recebido pelo gateway (decisão 427). */
  totalCents: number;
  /** O pagamento e, na publicação, as extensões que vão junto. */
  @ApiProperty({ type: [RefundPreviewItemResponse] }) items: RefundPreviewItemResponse[];
  /** Uma linha por indicador. */
  @ApiProperty({ type: [RefundPreviewCommissionResponse] })
  commissions: RefundPreviewCommissionResponse[];
  /** Para onde a saída do ar volta; só no reembolso de extensão. */
  @ApiProperty({ type: String, nullable: true, example: '2026-09-18' }) endDateAfter: string | null;
}

class PaymentMismatchResponse {
  receivedCents: number;
}

/** O detalhe do pagamento (RN04). */
export class AdminPaymentDetailResponse extends AdminPaymentRowResponse {
  periodStart: string;
  periodEnd: string;
  activationListCents: number;
  monthlyListCents: number;
  capDiscountCents: number;
  referralDiscountCents: number;
  pixDiscountCents: number;
  installmentInterestCents: number;
  @ApiProperty({ type: Number, nullable: true }) gatewayFeeCents: number | null;
  @ApiProperty({ type: Number, nullable: true }) netCents: number | null;
  payerTaxIdLast4: string;
  @ApiProperty({ type: String, nullable: true }) gatewayPaymentId: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) appliedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) appliedByAdminAt:
    string | null;
  @ApiProperty({ type: AdminPaymentReferrerResponse, nullable: true })
  referrer: AdminPaymentReferrerResponse | null;
  @ApiProperty({ type: AdminPaymentCommissionResponse, nullable: true })
  commission: AdminPaymentCommissionResponse | null;
  @ApiProperty({ type: AdminPaymentRefundResponse }) refund: AdminPaymentRefundResponse;
  @ApiProperty({ type: AdminPaymentDisputeResponse }) dispute: AdminPaymentDisputeResponse;
  /**
   * Passou do prazo de estorno do gateway (Pix: 90 dias; cartão: nunca, até o
   * Asaas confirmar): o Dialog do Reembolsar avisa antes que o estorno vai
   * falhar (RN05; decisão 316(11)(e)). A resposta do Reembolsar segue trazendo
   * o mesmo booleano (259(2)).
   */
  pastGatewayWindow: boolean;
  /** O que o Reembolsar faria; nulo quando não há o que reembolsar agora (420(1)). */
  @ApiProperty({ type: RefundPreviewResponse, nullable: true })
  refundPreview: RefundPreviewResponse | null;
  /** Por que o Reembolsar está desabilitado (420(2)). */
  @ApiProperty({ type: RefundBlockResponse, nullable: true })
  refundBlock: RefundBlockResponse | null;
  /** O valor menor recebido e não aplicado, com o alerta aberto (420(3)). */
  @ApiProperty({ type: PaymentMismatchResponse, nullable: true })
  mismatch: PaymentMismatchResponse | null;

  static fromDetail({ detail }: { detail: AdminPaymentDetailView }): AdminPaymentDetailResponse {
    return {
      ...detail,
      createdAt: detail.createdAt.toISOString(),
      paidAt: iso(detail.paidAt),
      appliedAt: iso(detail.appliedAt),
      appliedByAdminAt: iso(detail.appliedByAdminAt),
      refund: {
        ...detail.refund,
        requestedAt: iso(detail.refund.requestedAt),
        failedAt: iso(detail.refund.failedAt),
        refundedAt: iso(detail.refund.refundedAt),
      },
      commission: detail.commission && {
        ...detail.commission,
        parts: CommissionPartsResponse.from({ parts: detail.commission.parts }),
      },
      dispute: { disputedAt: iso(detail.dispute.disputedAt), deadline: detail.dispute.deadline },
    };
  }
}

export class AdminRefundResponse {
  @ApiProperty({ enum: ['refund_requested'] }) status: 'refund_requested';
  @ApiProperty({ type: [String], format: 'uuid' }) refundsPaymentIds: string[];
  /** Passou do prazo de estorno do gateway: o estorno vai falhar (B3-6; decisão 259(2)). */
  pastGatewayWindow: boolean;
}

export class AdminPaymentActionResponse {
  @ApiProperty({ enum: ['applied', 'refund_retried', 'refunded'] }) status: string;
}

export class CourtesyResponse {
  @ApiProperty({ example: '2027-02-14' }) previousEndDate: string;
  /** A nova data de saída do ar ("Data de saída do ar estendida para 14/05/2027."). */
  @ApiProperty({ example: '2027-05-14' }) newEndDate: string;
  /** O Pix de extensão pendente que a cortesia cancelou (B10-5). */
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) canceledPaymentId: string | null;
}

/** O envio do comprovante (decisão 259(1)): PDF, JPG ou PNG até 10 MB. */
export class RefundReceiptUploadBody {
  @ApiProperty({ enum: REFUND_RECEIPT_CONTENT_TYPES })
  @IsIn(REFUND_RECEIPT_CONTENT_TYPES)
  contentType: RefundReceiptContentType;

  @ApiProperty({ minimum: 1, maximum: REFUND_RECEIPT_MAX_BYTES })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(REFUND_RECEIPT_MAX_BYTES)
  sizeBytes: number;
}

class PresignedHeadersResponse {
  @ApiProperty({ name: 'Content-Type' }) 'Content-Type': string;
  @ApiProperty({ name: 'Content-Length' }) 'Content-Length': string;
}

export class RefundReceiptUploadResponse {
  /** A chave que vai no `receipt` do Registrar reembolso feito por fora. */
  receiptKey: string;
  /** O PUT do arquivo, com os cabeçalhos assinados. */
  url: string;
  @ApiProperty({ type: PresignedHeadersResponse }) headers: PresignedHeadersResponse;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
}
