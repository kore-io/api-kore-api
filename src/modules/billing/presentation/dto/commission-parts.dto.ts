import { ApiProperty } from '@nestjs/swagger';
import type { CommissionPartsSummary } from '@/modules/billing/domain/payouts/commission-parts';

/** As partes da comissão de um pagamento: uma por parcela do cartão (decisão 524). */
export class CommissionPartsResponse {
  /** Em quantas partes a comissão foi dividida; 1 no Pix e no cartão à vista. */
  @ApiProperty({ example: 12 }) total: number;
  /** "3 de 12": as partes cuja parcela já entrou na conta do Kore. */
  @ApiProperty({ example: 3 }) received: number;
  /** A soma das partes que ainda vão liberar. */
  @ApiProperty({ example: 5058 }) pendingCents: number;
  /** A soma das disponíveis fora de repasse. */
  @ApiProperty({ example: 561 }) availableCents: number;
  /** A soma das que estão num repasse ainda não pago. */
  @ApiProperty({ example: 0 }) inPayoutCents: number;
  /** A soma das já pagas num repasse. */
  @ApiProperty({ example: 1122 }) paidCents: number;
  /** Quando a próxima parte deve liberar; nulo sem nenhuma, ou quando só restam atrasadas. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) nextReleaseAt: string | null;
  /** Uma parcela passou da previsão sem entrar: diga que atrasou, sem data (decisão 524(6)). */
  @ApiProperty() late: boolean;

  static from({ parts }: { parts: CommissionPartsSummary }): CommissionPartsResponse {
    return { ...parts, nextReleaseAt: parts.nextReleaseAt?.toISOString() ?? null };
  }
}
