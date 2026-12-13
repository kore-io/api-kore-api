import type { Prisma } from '@/generated/prisma/client';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { CARD_INSTALLMENT_DAYS } from '@/modules/billing/domain/payments/payment-installments';
import {
  partAvailableAt,
  splitCommission,
} from '@/modules/billing/domain/payouts/commission-parts';

const DAY_MS = 24 * 60 * 60_000;

/**
 * As parcelas do pagamento de exemplo (decisão 524(9)): o Pix entra na hora; o cartão, uma
 * parcela a cada 32 dias. A que ainda não chegou à data fica só com a previsão.
 */
export async function seedInstallments({
  tx,
  paymentId,
  method,
  installments,
  paidAt,
  now,
}: {
  tx: Prisma.TransactionClient;
  paymentId: string;
  method: 'pix' | 'card';
  installments: number;
  paidAt: Date;
  now: Date;
}): Promise<{ number: number; expectedAt: Date; receivedAt: Date | null }[]> {
  const rows = Array.from({ length: method === 'pix' ? 1 : installments }, (_, index) => {
    const number = index + 1;
    const expectedAt =
      method === 'pix'
        ? paidAt
        : new Date(paidAt.getTime() + number * CARD_INSTALLMENT_DAYS * DAY_MS);
    return { number, expectedAt, receivedAt: expectedAt <= now ? expectedAt : null };
  });
  await tx.paymentInstallment.createMany({ data: rows.map((row) => ({ ...row, paymentId })) });
  return rows;
}

/**
 * A comissão de exemplo em partes, como a do pagamento de verdade (decisão 524(1)). `fixed` é a
 * situação do pagamento inteiro (bloqueada, retida, estornada); sem ela, cada parte segue a sua
 * parcela. Devolve os ids, da primeira parte à última.
 */
export async function seedCommissionParts({
  tx,
  payment,
  installments,
  commission,
  fixed,
  holdDays,
  now,
}: {
  tx: Prisma.TransactionClient;
  payment: { id: string; weddingId: string; referrerId: string; paidAt: Date };
  installments: readonly { number: number; expectedAt: Date; receivedAt: Date | null }[];
  commission: { amountCents: number; baseAmountCents: number; ratePercent: number };
  fixed: Pick<
    Prisma.CommissionUncheckedCreateInput,
    'status' | 'blockReason' | 'reversedAt'
  > | null;
  holdDays: number;
  now: Date;
}): Promise<{ id: string; status: string }[]> {
  const holdUntil = new Date(payment.paidAt.getTime() + holdDays * DAY_MS);
  const parts = splitCommission({ ...commission, installments: installments.length });
  const data = parts.map(({ paymentInstallment, ...part }, index) => {
    const installment = installments[paymentInstallment - 1];
    const availableAt = partAvailableAt({ holdUntil, installment });
    return {
      id: uuidV7({ now: payment.paidAt.getTime() + index }),
      createdAt: payment.paidAt,
      referrerId: payment.referrerId,
      weddingId: payment.weddingId,
      paymentId: payment.id,
      ...part,
      ratePercent: commission.ratePercent,
      holdUntil,
      availableAt,
      receivedAt: installment.receivedAt,
      ...(fixed ?? {
        status:
          installment.receivedAt && availableAt <= now
            ? ('available' as const)
            : ('pending' as const),
      }),
    };
  });
  await tx.commission.createMany({ data });
  return data.map(({ id, status }) => ({ id, status: status ?? 'pending' }));
}
