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
import { cleanLine } from '@/shared/kernel/text/clean-line';
import { normalizePixKey, PIX_KEY_TYPES, type PixKeyType } from '@/shared/kernel/pix/pix-key';
import { PIX_CITY_MAX, PIX_HOLDER_NAME_MAX } from '@/modules/gifts/domain/pix-key-data';
import type {
  PixKeyScreen,
  PixKeyShown,
} from '@/modules/gifts/application/pix-key/get-pix-key.use-case';

/** O teto de um payload EMV, com folga para o que vier colado em volta. */
const COPY_PASTE_MAX = 1000;

const trim = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;
/** O nome e a cidade numa linha, sem caracteres invisíveis (também os lidos de um QR). */
const singleLine = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? cleanLine({ value }) : value;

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

/** O nome do titular e a cidade (RN02 e RN08). */
export class PixKeyHolderBody {
  @ApiProperty({ example: 'Ana Beatriz Moreira', maxLength: PIX_HOLDER_NAME_MAX })
  @Transform(singleLine)
  @IsString()
  @IsNotEmpty()
  @MaxLength(PIX_HOLDER_NAME_MAX)
  @HasLatinCharacter()
  holderName: string;

  @ApiProperty({ example: 'Campinas', maxLength: PIX_CITY_MAX })
  @Transform(singleLine)
  @IsString()
  @IsNotEmpty()
  @MaxLength(PIX_CITY_MAX)
  @HasLatinCharacter()
  city: string;
}

/** Os dados da chave Pix do casal (RN02): os quatro obrigatórios. */
export class PixKeyDataBody extends PixKeyHolderBody {
  @ApiProperty({ enum: PIX_KEY_TYPES }) @IsIn(PIX_KEY_TYPES) keyType: PixKeyType;

  @ApiProperty({ example: 'ana.moreira@gmail.com' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @IsPixKeyOfType()
  key: string;
}

/** O copia e cola (RN03); a imagem vai em `multipart`, no campo `file`. */
export class ReadPixQrBody {
  @ApiPropertyOptional({ maxLength: COPY_PASTE_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(COPY_PASTE_MAX)
  copyPaste?: string;
}

/** O arquivo da imagem do QR, no `multipart` (RN03). */
export class ReadPixQrFileBody {
  @ApiProperty({ type: 'string', format: 'binary' }) file: unknown;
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

const PIX_KEY_KINDS = ['first', 'change', 'holder'] as const;
const PIX_KEY_STATUSES = [
  'pending_confirmation',
  'pending_activation',
  'active',
  'replaced',
  'canceled',
] as const;
const PIX_KEY_CANCEL_REASONS = [
  'user',
  'link',
  'expired',
  'blocked',
  'deletion_scheduled',
  'requester_removed',
  'access_email_changed',
] as const;
export const PIX_KEY_LOCK_CAUSES = ['access_email', 'owners'] as const;

export class ConfirmWeddingPixKeyBody {
  /** O token do fragmento do link do e-mail. */
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) token: string;
}

export class WeddingPixKeyRequestedResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: PIX_KEY_KINDS }) kind: (typeof PIX_KEY_KINDS)[number];
  /** Para onde o link de confirmação foi. */
  @ApiProperty({ example: 'ana***@gmail.com' }) emailMasked: string;
  @ApiProperty({ format: 'date-time' }) confirmExpiresAt: string;
}

export class WeddingPixKeyConfirmedResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['active', 'pending_activation'] }) status: 'active' | 'pending_activation';
  @ApiProperty({ format: 'date-time' }) activeFrom: string;
}

/** A chave em vigor, sem a chave inteira (RN16). */
export class WeddingPixKeyShown {
  @ApiProperty({ enum: PIX_KEY_TYPES }) keyType: PixKeyType;
  @ApiProperty({ example: 'ana***@gmail.com' }) keyMasked: string;
  @ApiProperty() holderName: string;
  @ApiProperty() city: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) activeFrom: string | null;
}

export class WeddingPixKeyRequester {
  @ApiProperty({ type: String, nullable: true }) firstName: string | null;
  @ApiProperty({ type: String, nullable: true }) emailMasked: string | null;
  @ApiProperty() isMe: boolean;
  /** A conta de quem pediu foi excluída (Conta RN11): nome e e-mail vêm nulos. */
  @ApiProperty() accountDeleted: boolean;
}

/** O pedido em andamento (só às pessoas donas). */
export class WeddingPixKeyPending extends WeddingPixKeyShown {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: PIX_KEY_KINDS }) kind: (typeof PIX_KEY_KINDS)[number];
  @ApiProperty({ enum: PIX_KEY_STATUSES }) status: (typeof PIX_KEY_STATUSES)[number];
  @ApiProperty({ format: 'date-time' }) requestedAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  confirmExpiresAt: string | null;
  /**
   * `email_change`: um e-mail de acesso foi trocado há pouco, e a chave só vale
   * quando o Cancelar da troca vencer (Conta RN04). Antes da confirmação, o
   * `activeFrom` vem nulo.
   */
  @ApiProperty({ enum: ['email_change'], nullable: true }) cause: 'email_change' | null;
  @ApiProperty({ type: WeddingPixKeyRequester }) requestedBy: WeddingPixKeyRequester;
}

/** Uma linha do Histórico de trocas (RN15). */
export class WeddingPixKeyHistoryItem extends WeddingPixKeyShown {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'date-time' }) requestedAt: string;
  @ApiProperty({ type: String, nullable: true }) requestedByName: string | null;
  /** A conta de quem pediu foi excluída (Conta RN11): o nome vem nulo. */
  @ApiProperty() requestedByNameAccountDeleted: boolean;
  @ApiProperty({ enum: PIX_KEY_KINDS }) kind: (typeof PIX_KEY_KINDS)[number];
  @ApiProperty({ enum: PIX_KEY_STATUSES }) status: (typeof PIX_KEY_STATUSES)[number];
  /** A chave em vigor quando o pedido foi feito; nula na primeira. */
  @ApiProperty({ type: String, nullable: true }) previousKeyMasked: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) canceledAt: string | null;
  @ApiProperty({ enum: PIX_KEY_CANCEL_REASONS, nullable: true })
  cancelReason: (typeof PIX_KEY_CANCEL_REASONS)[number] | null;
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

export function pixKeyShownResponse(current: PixKeyShown): WeddingPixKeyShown {
  return { ...current, activeFrom: iso(current.activeFrom) };
}

export function pixKeyHistoryResponse(
  row: NonNullable<PixKeyScreen['history']>[number],
): WeddingPixKeyHistoryItem {
  return {
    id: row.id,
    requestedAt: row.createdAt.toISOString(),
    requestedByName: row.requestedByName,
    requestedByNameAccountDeleted: row.requestedByAccountDeleted,
    kind: row.kind,
    status: row.effectiveStatus,
    keyType: row.keyType,
    keyMasked: row.keyMasked,
    previousKeyMasked: row.previousKeyMasked,
    holderName: row.holderName,
    city: row.city,
    activeFrom: iso(row.activeFrom),
    canceledAt: iso(row.canceledAt),
    cancelReason: row.cancelReason,
  };
}

export class WeddingPixKeyResponse {
  /** No Ver como o casal do suporte, nada da chave: "Só o admin vê a chave Pix." (RN12). */
  @ApiProperty() restricted: boolean;
  @ApiProperty({ type: WeddingPixKeyShown, nullable: true }) current: WeddingPixKeyShown | null;
  /** Só às pessoas donas; nulo sem pedido em andamento. */
  @ApiProperty({ type: WeddingPixKeyPending, nullable: true }) pending: WeddingPixKeyPending | null;
  /** A troca confirmada que ainda não vale, para todos os vínculos (RN01). */
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  changeInProgressUntil: string | null;
  /** Só às pessoas donas; nulo para os outros vínculos. */
  @ApiProperty({ type: [WeddingPixKeyHistoryItem], nullable: true })
  history: WeddingPixKeyHistoryItem[] | null;
  /** A trava de 48 h das pessoas donas (RN05); nulo sem trava. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  recentAccessChangeUntil: string | null;
  @ApiProperty({ enum: PIX_KEY_LOCK_CAUSES, nullable: true })
  recentAccessChangeCause: (typeof PIX_KEY_LOCK_CAUSES)[number] | null;
}

export class CancelPixKeyByLinkBody {
  /** O token do fragmento do link do e-mail. */
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) token: string;
}

/** Sem nada do casamento (RN10). */
export class PixKeyCanceledByLinkResponse {
  @ApiProperty({ enum: [true] }) canceled: true;
}
