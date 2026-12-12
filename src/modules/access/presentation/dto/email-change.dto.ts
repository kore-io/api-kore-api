import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

export class RequestEmailChangeBody {
  /** O endereço novo. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class EmailChangeRequestedResponse {
  /** O código vale 15 minutos. */
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiProperty({ format: 'date-time' }) resendAvailableAt: string;
}

export class ConfirmEmailChangeBody {
  @Matches(/^\d{6}$/)
  code: string;
}

export class EmailChangedResponse {
  /** O e-mail da conta, já o novo. */
  email: string;
}

export class CancelEmailChangeBody {
  /** O token do fragmento do link do e-mail. */
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) token: string;
}

export class EmailChangeCanceledResponse {
  /** A exclusão da conta pedida depois da troca também caiu. */
  deletionCanceled: boolean;
  /** O pedido de chave Pix feito depois da troca também caiu. */
  pixKeyCanceled: boolean;
}
