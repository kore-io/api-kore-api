import type { Commission } from '@/generated/prisma/client';
import type { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';

type PartState = Partial<
  Pick<
    Commission,
    'status' | 'availableAt' | 'receivedAt' | 'payoutId' | 'reversedAt' | 'blockReason'
  >
>;

/**
 * Troca a comissão de um pagamento pelas partes dela (decisão 524(1)), cada uma no estado
 * pedido. O valor e a base se dividem por igual, e a última parte leva o resto.
 */
export async function splitCommission({
  db,
  paymentId,
  parts,
}: {
  db: BackofficePrismaService;
  paymentId: string;
  parts: PartState[];
}): Promise<Commission[]> {
  const [whole] = await db.commission.findMany({ where: { paymentId } });
  await db.commission.deleteMany({ where: { paymentId } });
  const share = (total: number, index: number) => {
    const each = Math.floor(total / parts.length);
    return index < parts.length - 1 ? each : total - each * (parts.length - 1);
  };
  await db.commission.createMany({
    data: parts.map((part, index) => ({
      ...whole,
      id: uuidV7(),
      installmentNumber: index + 1,
      installmentCount: parts.length,
      amountCents: share(whole.amountCents, index),
      baseAmountCents: share(whole.baseAmountCents, index),
      ...part,
    })),
  });
  return db.commission.findMany({ where: { paymentId }, orderBy: { installmentNumber: 'asc' } });
}
