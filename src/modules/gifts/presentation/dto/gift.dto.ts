import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { OptionalNotNull } from '@/shared/http/optional-not-null';
import { cleanLine } from '@/shared/kernel/text/clean-line';
import { normalizeSiteText } from '@/modules/site/domain/site-sections';
import { SiteImageRefResponse } from '@/modules/site/presentation/dto/site.dto';
import type { GiftList } from '@/modules/gifts/application/gift-list/list-gifts.use-case';
import type { GiftView } from '@/modules/gifts/application/gift-list/gift-views.service';
import {
  GIFT_AMOUNT_MAX_CENTS as MAX_CENTS,
  GIFT_AMOUNT_MIN_CENTS as MIN_CENTS,
  GIFT_DESCRIPTION_MAX,
  GIFT_KINDS,
  GIFT_SUGGESTIONS_MAX,
  GIFT_TITLE_MAX,
  type GiftKind,
} from '@/modules/gifts/domain/gift';

/** Texto puro, nas regras das seções (RN01; Seções RN04): o título numa linha só. */
const line = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? cleanLine({ value }) : value;
/** A descrição guarda as quebras; em branco, é nenhuma. */
const optionalText = ({ value }: TransformFnParams): unknown => {
  if (typeof value !== 'string') return value;
  return normalizeSiteText({ value }) || null;
};

/** Os campos que criar e editar têm em comum (RN01 e RN02). */
class GiftOptionalFields {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: GIFT_DESCRIPTION_MAX })
  @Transform(optionalText)
  @IsOptional()
  @IsString()
  @MaxLength(GIFT_DESCRIPTION_MAX)
  description?: string | null;

  /** Uma imagem pronta do casamento; nula, a padrão do tema. */
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  imageId?: string | null;

  /** Só no item: o valor em centavos. */
  @ApiPropertyOptional({ type: 'integer', nullable: true, minimum: MIN_CENTS, maximum: MAX_CENTS })
  @IsOptional()
  @IsInt()
  @Min(MIN_CENTS)
  @Max(MAX_CENTS)
  amountCents?: number | null;

  /** Só na cota: de 1 a 4 valores sugeridos, sem repetição. */
  @ApiPropertyOptional({
    type: [Number],
    nullable: true,
    maxItems: GIFT_SUGGESTIONS_MAX,
    example: [10000, 20000, 50000],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(GIFT_SUGGESTIONS_MAX)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(MIN_CENTS, { each: true })
  @Max(MAX_CENTS, { each: true })
  suggestedAmountsCents?: number[] | null;
}

export class CreateGiftBody extends GiftOptionalFields {
  @ApiProperty({ enum: GIFT_KINDS }) @IsIn(GIFT_KINDS) kind: GiftKind;

  @ApiProperty({ example: 'Jogo de panelas', maxLength: GIFT_TITLE_MAX })
  @Transform(line)
  @IsString()
  @IsNotEmpty()
  @MaxLength(GIFT_TITLE_MAX)
  title: string;
}

/** Só o que vem muda; trocar o tipo pede os campos do tipo novo. */
export class UpdateGiftBody extends GiftOptionalFields {
  @ApiPropertyOptional({ enum: GIFT_KINDS })
  @OptionalNotNull()
  @IsIn(GIFT_KINDS)
  kind?: GiftKind;

  @ApiPropertyOptional({ example: 'Jogo de panelas', maxLength: GIFT_TITLE_MAX })
  @Transform(line)
  @OptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(GIFT_TITLE_MAX)
  title?: string;
}

export class MoveGiftBody {
  @ApiProperty({ enum: ['up', 'down'] }) @IsIn(['up', 'down']) direction: 'up' | 'down';
}

export class GiftResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: GIFT_KINDS }) kind: GiftKind;
  title: string;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: SiteImageRefResponse, nullable: true }) image: SiteImageRefResponse | null;
  @ApiProperty({ type: 'integer', nullable: true }) amountCents: number | null;
  @ApiProperty({ type: [Number], nullable: true }) suggestedAmountsCents: number[] | null;
  position: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) closedAt: string | null;
  /** Há presente informado não desfeito: a colaboradora não remove (RN07). */
  hasDeclarations: boolean;

  static from({ gift }: { gift: GiftView }): GiftResponse {
    return { ...gift, closedAt: gift.closedAt?.toISOString() ?? null };
  }
}

export class GiftListResponse {
  @ApiProperty({ type: [GiftResponse] }) data: GiftResponse[];
  /** Fora da lixeira, com os encerrados. */
  count: number;
  @ApiProperty({ example: 100 }) limit: number;

  static from({ list }: { list: GiftList }): GiftListResponse {
    return {
      data: list.data.map((gift) => GiftResponse.from({ gift })),
      count: list.count,
      limit: list.limit,
    };
  }
}
