import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { type Prisma, PrismaClient } from '@/generated/prisma/client';
import { AppConfigService } from '@/shared/config/app-config.service';

export const BACKOFFICE_DB_ROLE = 'kore_backoffice';

/**
 * Todas as consultas veem o banco no mesmo instante. Só para leitura: uma escrita aqui pode
 * falhar por concorrência. O prazo é maior que os 5 s do Prisma porque a Visão geral soma meses.
 */
export const SNAPSHOT_OPTIONS = { isolationLevel: 'RepeatableRead', timeout: 15_000 } as const;

/**
 * Conexão do backoffice e das rotinas agendadas, que atravessam os casamentos
 * (ADR de multi-tenant, item 5). Cada conexão assume o papel kore_backoffice,
 * porque o BYPASSRLS não é herdado por participação no papel. Não usar em
 * rota de produto: ali vale o PrismaService, sujeito à RLS.
 */
@Injectable()
export class BackofficePrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: AppConfigService) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get({ key: 'DATABASE_BACKOFFICE_URL' }),
        options: `-c role=${BACKOFFICE_DB_ROLE}`,
      }),
    });
  }

  /** Uma resposta com mais de uma consulta, num retrato só (ver SNAPSHOT_OPTIONS). */
  readSnapshot<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.$transaction(work, SNAPSHOT_OPTIONS);
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
