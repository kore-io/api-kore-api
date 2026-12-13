import type { Prisma } from '@/generated/prisma/client';

/** Há partes de comissão desta pessoa que ainda esperam a parcela do cartão (524(4)). */
export async function hasInstallmentsToCome({
  db,
  userId,
}: {
  db: Prisma.TransactionClient;
  userId: string;
}): Promise<boolean> {
  const open = await db.commission.count({
    where: {
      referrer: { userId },
      installmentCount: { gt: 1 },
      receivedAt: null,
      status: { in: ['pending', 'held', 'blocked'] },
    },
  });
  return open > 0;
}
