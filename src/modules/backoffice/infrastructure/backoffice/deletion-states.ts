import type { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import {
  type DataSubjectState,
  dataSubjectState,
} from '@/modules/backoffice/domain/data-subject-request';

/**
 * O estado do pedido de exclusão de cada pessoa (o mais recente que não foi cancelado), sem
 * nenhum dado do pedido: é o que o suporte vê na pessoa (Conta RN19; 484 v2). Quem não pediu, ou
 * desistiu, fica de fora.
 */
export async function deletionStatesOf({
  db,
  userIds,
}: {
  db: Pick<BackofficePrismaService, 'accountDeletionRequest'>;
  userIds: string[];
}): Promise<Map<string, DataSubjectState>> {
  if (userIds.length === 0) return new Map();
  const requests = await db.accountDeletionRequest.findMany({
    where: { userId: { in: userIds }, status: { not: 'canceled' } },
    orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
    select: { userId: true, status: true },
  });
  const states = new Map<string, DataSubjectState>();
  for (const request of requests) {
    const state = dataSubjectState({ status: request.status });
    if (state && !states.has(request.userId)) states.set(request.userId, state);
  }
  return states;
}
