import { ApiProperty } from '@nestjs/swagger';
import type { DeletionHold } from '@/shared/kernel/account/deletion-hold';

export const DELETION_HOLD_KINDS: DeletionHold['kind'][] = [
  'dispute',
  'refund_in_progress',
  'wedding_blocked',
  'refund_window',
  'payout_processing',
];

/** O que segura a lápide da conta que pediu a exclusão (Conta RN11; contrato C10). */
export class DeletionHoldResponse {
  @ApiProperty({ enum: DELETION_HOLD_KINDS }) kind: DeletionHold['kind'];
  /** Até quando a trava dura, quando se sabe (a janela do Desistir); senão `null`. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) until: string | null;
}
