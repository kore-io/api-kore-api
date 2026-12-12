import type { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';

/**
 * A conta excluída que ainda espera a lápide, como a execução a deixa: os vínculos
 * encerrados e o nome ainda na linha, para o teste provar que a marca sai do status
 * (Conta RN10 e RN11).
 */
export async function markAccountDeleted({
  db,
  userId,
}: {
  db: BackofficePrismaService;
  userId: string;
}): Promise<void> {
  await db.membership.updateMany({
    where: { userId, removedAt: null },
    data: { removedAt: new Date(), removedByUserId: userId },
  });
  await db.user.update({
    where: { id: userId },
    data: { status: 'deleted', deletedAt: new Date() },
  });
}
