import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { Transform } from 'class-transformer';
import type { PartyDeclaration } from '@/modules/gifts/application/ports/declaration-store.port';
import { DECLARATION_MESSAGE_MAX, declarationMessage } from '@/modules/gifts/domain/declaration';
import { GIFT_AMOUNT_MAX_CENTS, GIFT_AMOUNT_MIN_CENTS } from '@/modules/gifts/domain/gift';
import { OptionalNotNull } from '@/shared/http/optional-not-null';

/** Sem caractere de controle, fora a quebra de linha e a tabulação (decisão 394). */
const MESSAGE_CHARACTERS = /^(?:\P{Cc}|[\n\t])*$/u;

export class DeclareGiftBody {
  /** Um convidado com nome do grupo (RN03). */
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  signedByGuestId: string;

  @ApiProperty({
    type: 'integer',
    minimum: GIFT_AMOUNT_MIN_CENTS,
    maximum: GIFT_AMOUNT_MAX_CENTS,
  })
  @IsInt()
  @Min(GIFT_AMOUNT_MIN_CENTS)
  @Max(GIFT_AMOUNT_MAX_CENTS)
  amountCents: number;

  /** Texto puro, contado sem os espaços das pontas; vazio, sem mensagem. */
  @ApiProperty({ required: false, maxLength: DECLARATION_MESSAGE_MAX })
  @OptionalNotNull()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? (declarationMessage({ value }) ?? '') : value,
  )
  @IsString()
  @MaxLength(DECLARATION_MESSAGE_MAX)
  @Matches(MESSAGE_CHARACTERS)
  message?: string;
}

/** O aviso gravado; na repetição do envio, o original (RN04). */
export class GiftDeclarationResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  /** Nulo quando o presente já foi apagado. */
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) giftId: string | null;
  /** O título no momento do aviso. */
  giftTitle: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) signedByGuestId: string | null;
  @ApiProperty({ type: 'integer' }) amountCents: number;
  @ApiProperty({ type: String, nullable: true }) message: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;

  static from({ declaration }: { declaration: PartyDeclaration }): GiftDeclarationResponse {
    return { ...declaration, createdAt: declaration.createdAt.toISOString() };
  }
}
