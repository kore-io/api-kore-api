import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateBy,
  type ValidationArguments,
} from 'class-validator';
import { brCodeText } from '@/shared/kernel/pix/br-code';
import { normalizePixKey, PIX_KEY_TYPES, type PixKeyType } from '@/shared/kernel/pix/pix-key';
import { PIX_CITY_MAX, PIX_HOLDER_NAME_MAX } from '@/modules/gifts/domain/pix-key-data';

/** O teto de um payload EMV, com folga para o que vier colado em volta. */
const COPY_PASTE_MAX = 1000;

const trim = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * A chave no formato do tipo (RN02); a mensagem não leva a chave. O vazio fica
 * com o `IsNotEmpty`, para o app mostrar um texto só.
 */
function IsPixKeyOfType(): PropertyDecorator {
  return ValidateBy({
    name: 'isPixKeyOfType',
    validator: {
      validate: (value: unknown, args?: ValidationArguments) => {
        if (value === '') return true;
        const type = (args?.object as { keyType?: unknown }).keyType;
        return (
          typeof value === 'string' &&
          (PIX_KEY_TYPES as readonly unknown[]).includes(type) &&
          normalizePixKey({ type: type as PixKeyType, value }) !== null
        );
      },
      defaultMessage: () => 'key must be a valid Pix key for keyType',
    },
  });
}

/** Pelo menos uma letra ou número latino, o que sobra no código Pix (RN02 e RN17). */
function HasLatinCharacter(): PropertyDecorator {
  return ValidateBy({
    name: 'hasLatinCharacter',
    validator: {
      validate: (value: unknown) =>
        value === '' ||
        (typeof value === 'string' && brCodeText({ value, max: value.length }) !== ''),
      defaultMessage: (args?: ValidationArguments) =>
        `${args?.property} must have a latin letter or digit`,
    },
  });
}

/** Os dados da chave Pix do casal (RN02): os quatro obrigatórios. */
export class PixKeyDataBody {
  @ApiProperty({ enum: PIX_KEY_TYPES }) @IsIn(PIX_KEY_TYPES) keyType: PixKeyType;

  @ApiProperty({ example: 'ana.moreira@gmail.com' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @IsPixKeyOfType()
  key: string;

  @ApiProperty({ example: 'Ana Beatriz Moreira', maxLength: PIX_HOLDER_NAME_MAX })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(PIX_HOLDER_NAME_MAX)
  @HasLatinCharacter()
  holderName: string;

  @ApiProperty({ example: 'Campinas', maxLength: PIX_CITY_MAX })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(PIX_CITY_MAX)
  @HasLatinCharacter()
  city: string;
}

/** O copia e cola (RN03); a imagem vai em `multipart`, no campo `file`. */
export class ReadPixQrBody {
  @ApiPropertyOptional({ maxLength: COPY_PASTE_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(COPY_PASTE_MAX)
  copyPaste?: string;
}

export class ReadPixQrResponse {
  @ApiProperty({ enum: PIX_KEY_TYPES }) keyType: PixKeyType;
  /** A chave que a própria pessoa enviou, no formato do DICT. */
  @ApiProperty() key: string;
  /** Como veio no código: pode estar cortado em 25 caracteres e sem acento. */
  @ApiProperty() holderName: string;
  @ApiProperty() city: string;
}

export class PixQrPreviewResponse {
  /** O QR em SVG, sem valor. */
  @ApiProperty() qrSvg: string;
  @ApiProperty() copyPaste: string;
}
