import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type {
  PaymentReconciliationReader,
  ReconcilingPayment,
} from '@/modules/billing/application/ports/payment-reconciliation.reader.port';

const SELECT = {
  id: true,
  weddingId: true,
  kind: true,
  method: true,
  status: true,
  shortCode: true,
  amountCents: true,
  gatewayChargedCents: true,
  pixCopyPaste: true,
  dueAt: true,
  createdAt: true,
  refundRequestedAt: true,
  refundFailedAt: true,
} as const;

/** O prazo da contestação (Pagamentos e arrependimento RN06; decisão 515(1)). */
const CHECK_DAYS = 180;
/** No parcelado, o gateway recebe uma parcela a cada 32 dias (decisão 515(1)). */
const INSTALLMENT_DAYS = 32;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pela conexão do backoffice (kore_backoffice), fora de transação (RN19). */
@Injectable()
export class PrismaPaymentReconciliationReader implements PaymentReconciliationReader {
  constructor(private readonly db: BackofficePrismaService) {}

  stalePending({
    createdBefore,
    weddingId,
    limit,
  }: {
    createdBefore: Date;
    weddingId?: string;
    limit: number;
  }): Promise<ReconcilingPayment[]> {
    // Pelo índice parcial dos pendentes por created_at.
    return this.db.payment.findMany({
      where: {
        status: 'pending',
        createdAt: { lt: createdBefore },
        ...(weddingId ? { weddingId } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: SELECT,
    });
  }

  async settled({
    now,
    monthDays,
    afterId,
    untilId,
    weddingId,
    limit,
  }: {
    now: Date;
    monthDays: number[];
    afterId: string | null;
    untilId?: string | null;
    weddingId?: string;
    limit: number;
  }): Promise<ReconcilingPayment[]> {
    // O fim do id v7 é sorteado: os 4 últimos dígitos espalham os dias 1 a 28.
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM payments p
      WHERE (p.status IN ('refund_requested', 'disputed')
          OR (p.status = 'paid' AND (
            p.paid_at IS NULL
            OR p.paid_at + make_interval(days => ${CHECK_DAYS}::int
                 + CASE WHEN p.installments > 1
                        THEN p.installments * ${INSTALLMENT_DAYS}::int ELSE 0 END) >= ${now}
            OR ('x' || right(p.id::text, 4))::bit(16)::int % 28 + 1 = ANY(${monthDays}::int[]))))
        ${afterId ? Prisma.sql`AND p.id > ${afterId}::uuid` : Prisma.empty}
        ${untilId ? Prisma.sql`AND p.id <= ${untilId}::uuid` : Prisma.empty}
        ${weddingId ? Prisma.sql`AND p.wedding_id = ${weddingId}::uuid` : Prisma.empty}
      ORDER BY p.id
      LIMIT ${limit}`;
    if (rows.length === 0) return [];
    return this.db.payment.findMany({
      where: { id: { in: rows.map((row) => row.id) } },
      orderBy: { id: 'asc' },
      select: SELECT,
    });
  }

  refundsNeverAttempted({
    requestedBefore,
    weddingId,
    limit,
  }: {
    requestedBefore: Date;
    weddingId?: string;
    limit: number;
  }) {
    return this.db.payment.findMany({
      where: {
        status: 'refund_requested',
        refundAttempts: 0,
        refundFailedAt: null,
        refundRequestedAt: { lt: requestedBefore },
        ...(weddingId ? { weddingId } : {}),
      },
      orderBy: { refundRequestedAt: 'asc' },
      take: limit,
      select: { id: true },
    });
  }

  byReferences({ references }: { references: string[] }): Promise<ReconcilingPayment[]> {
    // A referência de outro sistema no gateway não é um UUID: não é do Kore.
    const ids = references.filter((reference) => UUID.test(reference));
    if (ids.length === 0) return Promise.resolve([]);
    return this.db.payment.findMany({ where: { id: { in: ids } }, select: SELECT });
  }
}
