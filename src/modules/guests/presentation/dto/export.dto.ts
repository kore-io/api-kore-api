import { ApiHideProperty, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsOptional, IsUUID, ValidateIf } from 'class-validator';
import {
  EXPORT_COLUMNS,
  EXPORT_FORMATS,
  EXPORT_WHO,
  XLSX_ONLY_COLUMNS,
  type ExportColumn,
  type ExportFormat,
  type ExportWho,
} from '@/modules/guests/domain/exports/export';

/** "name,party,rsvp" vira a lista; espaços nas pontas saem. */
const splitList = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : value;

/** A Lista da portaria não recebe filtro nem colunas (RN13). */
const isFiltered = (query: { format?: string }) => query.format !== 'door_list';

export class ExportGuestsQuery {
  /** xlsx, pdf (RN01) ou door_list, o PDF "Lista da portaria" (RN13). */
  @ApiProperty({ enum: EXPORT_FORMATS }) @IsIn(EXPORT_FORMATS) format: ExportFormat;

  /** Obrigatório em xlsx e pdf; a Lista da portaria não tem filtro. */
  @ApiPropertyOptional({ enum: EXPORT_WHO })
  @ValidateIf(isFiltered)
  @IsIn(EXPORT_WHO)
  who?: ExportWho;

  /** Id de uma tag ativa; obrigatório com who=tag. */
  @IsOptional() @IsUUID() tag?: string;

  /**
   * Uma ou mais, separadas por vírgula; o arquivo segue a ordem da tela. No
   * OpenAPI, o parâmetro é declarado na rota (EXPORT_COLUMNS_QUERY): aqui ele
   * vira lista, e o plugin o publicaria como string com `items`.
   */
  @ApiHideProperty()
  @Transform(splitList)
  @ValidateIf(isFiltered)
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(EXPORT_COLUMNS, { each: true })
  columns?: ExportColumn[];
}

/** O `columns` no OpenAPI: uma string, com as colunas separadas por vírgula. */
export const EXPORT_COLUMNS_QUERY = {
  name: 'columns',
  required: false,
  description: `Obrigatório em xlsx e pdf. Uma ou mais, separadas por vírgula: ${EXPORT_COLUMNS.join(', ')}. ${XLSX_ONLY_COLUMNS.join(' e ')} só saem no xlsx.`,
  schema: {
    type: 'string' as const,
    pattern: `^(${EXPORT_COLUMNS.join('|')})(,(${EXPORT_COLUMNS.join('|')}))*$`,
    example: 'name,party,ageGroup,dietaryRestriction,rsvp',
  },
};
