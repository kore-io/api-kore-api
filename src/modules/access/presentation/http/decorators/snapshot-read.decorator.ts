import { SetMetadata } from '@nestjs/common';

export const SNAPSHOT_READ = 'snapshotRead';

/**
 * Todas as consultas da rota veem o banco no mesmo instante. Para a resposta que
 * junta dados gravados juntos (o pagamento e a data; a comissão e o ajuste): em
 * consultas soltas, uma gravação no meio mistura o antes e o depois. Só em GET
 * que não grava nada: no retrato, uma escrita pode falhar por concorrência.
 */
export const SnapshotRead = (): MethodDecorator => SetMetadata(SNAPSHOT_READ, true);
