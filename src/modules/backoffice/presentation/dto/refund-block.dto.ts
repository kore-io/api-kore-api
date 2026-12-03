import { ApiProperty } from '@nestjs/swagger';

/** Por que o Reembolsar está desabilitado (decisão 420(2)). */
export class RefundBlockResponse {
  @ApiProperty({
    enum: ['disputed', 'already_requested', 'later_courtesy', 'not_last_extension'],
  })
  reason: string;
  /** O prazo da defesa, ou o dia do pedido; nulo nos outros motivos. */
  @ApiProperty({ type: String, nullable: true, example: '2026-11-16' }) date: string | null;
}
