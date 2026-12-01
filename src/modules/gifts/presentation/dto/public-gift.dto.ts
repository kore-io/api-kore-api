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

/** O aviso do grupo neste presente (Presentes informados RN05). */
export class MyGiftDeclarationResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: 'integer' }) amountCents: number;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

/** Um convidado com nome do grupo, que pode assinar (Presentes informados RN03). */
export class GiftSignerResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  name: string;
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
  /** Só para o grupo, ou a prévia como grupo de uma pessoa dona; nos outros, nulo. */
  @ApiProperty({ type: MyGiftDeclarationResponse, nullable: true })
  myDeclaration: MyGiftDeclarationResponse | null;
}

export class PublicGiftListResponse {
  /** `no_key`: o aviso, sem cartões; `available`: a lista. */
  @ApiProperty({ enum: GIFT_SECTION_STATES }) state: GiftSectionState;
  @ApiProperty({ type: [PublicGiftResponse] }) items: PublicGiftResponse[];
  /** Quem pode assinar o aviso; nulo para o visitante. */
  @ApiProperty({ type: [GiftSignerResponse], nullable: true }) signers: GiftSignerResponse[] | null;

  static from({ gifts }: { gifts: PublicGifts }): PublicGiftListResponse {
    return {
      state: gifts.state,
      signers: gifts.signers,
      items: gifts.items.map(({ myDeclaration, ...item }) => ({
        ...item,
        myDeclaration: myDeclaration && {
          ...myDeclaration,
          createdAt: myDeclaration.createdAt.toISOString(),
        },
      })),
    };
  }
}
