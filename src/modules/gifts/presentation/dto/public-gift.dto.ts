import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import type { PublicGifts } from '@/modules/gifts/application/public/get-public-gifts.use-case';
import { GIFT_KINDS, type GiftKind } from '@/modules/gifts/domain/gift';
import { GIFT_SECTION_STATES, type GiftSectionState } from '@/modules/site/domain/gift-section';

export class GiftPixCodeQuery {
  /** Só na cota, em centavos (RN06); no item, é ignorado. */
  @ApiProperty({ required: false, type: 'integer', minimum: 100, maximum: 2000000 })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  amountCents?: string;
}

/** O código Pix com o valor (Presentes no site RN07): não é guardado. */
export class GiftPixCodeResponse {
  amountCents: number;
  /** O titular, para o aviso "Confira o nome no seu banco antes de pagar". */
  holderName: string;
  copyPaste: string;
  /** O QR em SVG, sobre fundo claro. */
  qrSvg: string;
}

export class PublicGiftImageResponse {
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
}

/** Um presente no site (Presentes no site RN04): nada da chave (RN09). */
export class PublicGiftResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: GIFT_KINDS }) kind: GiftKind;
  title: string;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: PublicGiftImageResponse, nullable: true })
  image: PublicGiftImageResponse | null;
  @ApiProperty({ type: 'integer', nullable: true }) amountCents: number | null;
  @ApiProperty({ type: [Number], nullable: true }) suggestedAmountsCents: number[] | null;
}

export class PublicGiftListResponse {
  /** `no_key`: o aviso, sem cartões; `available`: a lista. */
  @ApiProperty({ enum: GIFT_SECTION_STATES }) state: GiftSectionState;
  @ApiProperty({ type: [PublicGiftResponse] }) items: PublicGiftResponse[];

  static from({ gifts }: { gifts: PublicGifts }): PublicGiftListResponse {
    return { state: gifts.state, items: gifts.items };
  }
}
