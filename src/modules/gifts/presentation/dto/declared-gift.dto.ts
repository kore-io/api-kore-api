import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { DeclaredGiftPage } from '@/modules/gifts/application/declarations/list-declared-gifts.use-case';

export class DeclaredGiftsQuery {
  /** Só os avisos deste presente. */
  @ApiProperty({ required: false, format: 'uuid' }) @IsOptional() @IsUUID() giftId?: string;

  /** `true`: só os ocultos, para quem é do casal (RN07). */
  @ApiProperty({ required: false, enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  hidden?: 'true' | 'false';

  /** O `nextCursor` da página anterior. */
  @IsOptional() @IsString() @MaxLength(200) cursor?: string;
}

/**
 * Um aviso (RN06). O valor, a mensagem e quem assinou só vêm para as pessoas
 * donas e o Admin no Ver como o casal; para os outros, os 3 campos não existem
 * na resposta (RN08).
 */
export class DeclaredGiftResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) giftId: string | null;
  /** O título no momento do aviso. */
  giftTitle: string;
  /** Nulo: "Grupo removido" (RN13). */
  @ApiProperty({ type: String, nullable: true }) partyName: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  /** Nulo: "Pessoa removida" (RN13). */
  @ApiProperty({ type: String, required: false, nullable: true }) signerName?: string | null;
  @ApiProperty({ type: 'integer', required: false }) amountCents?: number;
  @ApiProperty({ type: String, required: false, nullable: true }) message?: string | null;
}

export class DeclaredGiftOptionResponse {
  @ApiProperty({ format: 'uuid' }) giftId: string;
  title: string;
}

export class DeclaredGiftPageResponse {
  /** Do mais novo para o mais antigo, 50 por vez, sem total em R$ (RN06). */
  @ApiProperty({ type: [DeclaredGiftResponse] }) data: DeclaredGiftResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  /** As opções do filtro Presente: os dos avisos desta visão (ativos ou ocultos). */
  @ApiProperty({ type: [DeclaredGiftOptionResponse] }) giftOptions: DeclaredGiftOptionResponse[];

  static from({ page }: { page: DeclaredGiftPage }): DeclaredGiftPageResponse {
    return {
      ...page,
      data: page.data.map(({ details, createdAt, ...row }) => ({
        ...row,
        createdAt: createdAt.toISOString(),
        ...details,
      })),
    };
  }
}
