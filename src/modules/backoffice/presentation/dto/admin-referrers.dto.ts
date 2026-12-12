import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  NotEquals,
} from 'class-validator';
import { AdminReasonBody } from './admin-weddings.dto';
import {
  RequestPixKeyBody,
  SetTaxIdBody,
} from '@/modules/referral/presentation/dto/payout-data.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Corrigir CPF ou CNPJ (RN08; decisão 74): o documento novo e o motivo. */
export class CorrectTaxIdBody extends SetTaxIdBody {
  @ApiProperty({ minLength: 10, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;
}

/**
 * Cadastrar a chave do saldo guardado de quem saiu (Conta RN15): a chave, o CPF ou CNPJ que a
 * pessoa informou (conferido com o do cadastro) e o motivo.
 */
export class ClosingPixKeyBody extends RequestPixKeyBody {
  @ApiProperty({ example: '529.982.247-25', description: 'Conferido com o documento do cadastro.' })
  @IsString()
  @MaxLength(20)
  taxId: string;

  @ApiProperty({ minLength: 10, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;
}

export class ClosingPixKeyResponse {
  /** "jul***@pradoassessoria.com.br" */
  @ApiProperty({ example: 'jul***@pradoassessoria.com.br' }) pixKeyMasked: string;
}

/** Ajustar a comissão (RN08): Somar (+) ou Descontar (−), em centavos, e o motivo. */
export class AdjustmentBody {
  @ApiProperty({ example: -1000, description: 'Diferente de zero; negativo desconta.' })
  @IsInt()
  @NotEquals(0)
  @Min(-10_000_000)
  @Max(10_000_000)
  amountCents: number;

  @ApiProperty({ minLength: 10, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;
}

export class ReferrerBlockResponse {
  @ApiProperty({ enum: ['blocked'] }) status: 'blocked';
  /** Os repasses pedidos que ficaram retidos. */
  @ApiProperty({ type: [String], format: 'uuid' }) heldPayoutIds: string[];
}

export class ReferrerUnblockResponse {
  @ApiProperty({ enum: ['active'] }) status: 'active';
}

export class CommissionBlockResponse {
  @ApiProperty({ enum: ['blocked'] }) status: 'blocked';
  /** O repasse pedido retido por ela, se havia. */
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) heldPayoutId: string | null;
}

export class CommissionUnblockResponse {
  /** `held` com o pagamento em disputa ou em estorno: segue o desfecho (decisão 290(4)). */
  @ApiProperty({ enum: ['pending', 'available', 'held'] }) status: 'pending' | 'available' | 'held';
  /** O casamento da comissão segue bloqueado: "O casamento continua bloqueado." (decisão 284(3)). */
  weddingBlocked: boolean;
}

export class AdjustmentResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
}

export class CorrectTaxIdResponse {
  @ApiProperty({ enum: ['cpf', 'cnpj'] }) taxIdType: 'cpf' | 'cnpj';
  @ApiProperty({ example: '***.982.247-**' }) taxIdMasked: string;
}

/**
 * Trocar o e-mail de quem não consegue entrar, pela pessoa indicadora (Conta
 * RN07): a única conferência é o CPF ou CNPJ que a pessoa informou.
 */
export class ChangeReferrerAccessEmailBody extends AdminReasonBody {
  @ApiProperty({ example: 'juliana.nova@gmail.com' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail()
  @MaxLength(254)
  newEmail: string;

  /** Comparado pelo hash; o número guardado nunca é mostrado. */
  @ApiProperty({ example: '123.456.789-09' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  taxId: string;
}
