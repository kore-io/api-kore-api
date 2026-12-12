import type { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';

/**
 * A conta excluída que ainda espera a lápide: o nome continua na linha, para o teste
 * provar que a marca sai do status (Conta RN11).
 */
export async function markAccountDeleted({
  db,
  userId,
}: {
  db: BackofficePrismaService;
  userId: string;
}): Promise<void> {
  await db.user.update({
    where: { id: userId },
    data: { status: 'deleted', deletedAt: new Date() },
  });
}
