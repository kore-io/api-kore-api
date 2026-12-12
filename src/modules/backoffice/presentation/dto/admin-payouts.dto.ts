import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  PAYOUT_QUEUE_TABS,
  type ClosingCheckRow,
  type PayoutQueueRow,
  type PayoutQueueTab,
} from '@/modules/billing/application/ports/payout-admin.store.port';
import { RELEASE_BLOCK_REASONS } from '@/modules/billing/domain/payouts/payout-release';

export class AdminPayoutsQuery {
  /** Solicitados · Retidos · Histórico (decisão 259(3)). */
  @ApiProperty({ enum: PAYOUT_QUEUE_TABS, required: false, default: 'requested' })
  @IsOptional()
  @IsIn(PAYOUT_QUEUE_TABS)
  status?: PayoutQueueTab;

  /** Os repasses de um indicador (a aba Repasses do detalhe da cerimonialista). */
  @ApiProperty({ required: false, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  referrerId?: string;

  @ApiProperty({ required: false, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

class AdminPayoutReferrerResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['planner', 'seller'] }) kind: 'planner' | 'seller';
  name: string;
  /** A conta foi excluída (Conta RN11). */
  @ApiProperty() accountDeleted: boolean;
}

class AdminHeldCommissionResponse {
  /** "Comissão estornada: Ana e Marcos, R$ 67,42"; nulo com o casamento apagado. */
  @ApiProperty({ type: String, nullable: true }) coupleNames: string | null;
  amountCents: number;
  @ApiProperty({ enum: ['held', 'reversed', 'blocked'] }) status: string;
  /** Só na bloqueada; `wedding_blocked` é "Comissão bloqueada: casamento de {casal} bloqueado". */
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['self_referral', 'referrer_blocked', 'admin', 'wedding_blocked'],
  })
  blockReason: string | null;
  /** "Comissão em estorno: …" ou "Comissão contestada: …", pelo status do pagamento (424). */
  @ApiProperty({ type: String, nullable: true, enum: ['refund', 'dispute'] })
  heldBy: string | null;
}

class AdminPayoutReleaseBlockResponse {
  @ApiProperty({ enum: RELEASE_BLOCK_REASONS }) reason: string;
  /** O repasse mínimo, para "Abaixo de R$ 50 depois do estorno". */
  @ApiProperty({ example: 5000 }) minimumCents: number;
}

class AdminPayoutResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['requested', 'held', 'processing', 'paid', 'rejected'] }) status: string;
  /** O repasse de encerramento, criado pela API para a conta excluída (Conta RN15; C17). */
  closing: boolean;
  @ApiProperty({ type: AdminPayoutReferrerResponse }) referrer: AdminPayoutReferrerResponse;
  amountCents: number;
  pixKeyMasked: string;
  /** O tipo da chave gravada no pedido. */
  @ApiProperty({ enum: ['cpf', 'cnpj', 'email', 'phone', 'random'] }) pixKeyType: string;
  /** Nulo até o Pix de saída do Asaas (424(1)). */
  @ApiProperty({ type: String, nullable: true }) receiptUrl: string | null;
  @ApiProperty({ format: 'date-time' }) requestedAt: string;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['refund', 'pix_key_change', 'referrer_blocked', 'dispute', 'commission_blocked'],
  })
  holdReason: string | null;
  @ApiProperty({ type: [AdminHeldCommissionResponse] })
  heldCommissions: AdminHeldCommissionResponse[];
  /** "Troca de chave Pix em andamento, vale em 28/09 às 14h". */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) pixKeyActiveFrom:
    string | null;
  /** O valor do Liberar (só no retido): sem as estornadas e as bloqueadas. */
  @ApiProperty({ type: Number, nullable: true }) releaseAmountCents: number | null;
  /** No retido, por que o Liberar está desabilitado (424(4)). */
  @ApiProperty({ type: AdminPayoutReleaseBlockResponse, nullable: true })
  releaseBlock: AdminPayoutReleaseBlockResponse | null;
  /** No em processamento com a falha aberta: há o Tentar o Pix de novo (424(3)). */
  canRetry: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) processingAt: string | null;
  @ApiProperty({ type: String, nullable: true }) lastError: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) paidAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) rejectedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) rejectReason: string | null;
}

/** O encerramento de quem saiu que espera o Admin e ainda não tem repasse (Conta RN15). */
class AdminClosingCheckResponse {
  @ApiProperty({ format: 'uuid' }) referrerId: string;
  /** Nulo na conta excluída. */
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  /** A conta foi excluída (Conta RN11). */
  @ApiProperty() accountDeleted: boolean;
  @ApiProperty({ enum: ['checking', 'no_pix_key'] }) state: 'checking' | 'no_pix_key';
  @ApiProperty({
    type: String,
    enum: ['open_payout', 'recent_pix_key', 'rejected_payout'],
    nullable: true,
  })
  reason: 'open_payout' | 'recent_pix_key' | 'rejected_payout' | null;
  balanceCents: number;
  @ApiProperty({ format: 'date-time' }) since: string;
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

export class AdminPayoutsResponse {
  @ApiProperty({ type: [AdminPayoutResponse] }) items: AdminPayoutResponse[];
  /** "Encerramento em conferência": quem saiu e espera o Admin, em qualquer aba. */
  @ApiProperty({ type: [AdminClosingCheckResponse] }) closingChecks: AdminClosingCheckResponse[];
  page: number;
  pageSize: number;
  total: number;

  static from({
    page,
    result,
  }: {
    page: number;
    result: {
      items: PayoutQueueRow[];
      total: number;
      pageSize: number;
      closingChecks: ClosingCheckRow[];
    };
  }): AdminPayoutsResponse {
    return {
      closingChecks: result.closingChecks.map((check) => ({
        ...check,
        since: check.since.toISOString(),
      })),
      page,
      pageSize: result.pageSize,
      total: result.total,
      items: result.items.map((row) => ({
        ...row,
        requestedAt: row.requestedAt.toISOString(),
        pixKeyActiveFrom: iso(row.pixKeyActiveFrom),
        processingAt: iso(row.processingAt),
        paidAt: iso(row.paidAt),
        rejectedAt: iso(row.rejectedAt),
      })),
    };
  }
}

export class PayoutActionResponse {
  @ApiProperty({
    enum: ['processing', 'paid', 'failed', 'pending', 'unchanged', 'rejected', 'requested', 'held'],
  })
  status: string;
  /** O valor depois do Liberar. */
  @ApiProperty({ required: false }) amountCents?: number;
}
