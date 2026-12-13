import { groupCommissionParts } from '@/modules/billing/domain/payouts/commission-parts';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type {
  AdminPaymentDetail,
  AdminPaymentQuery,
  AdminPaymentRow,
  AdminPaymentsReader,
} from '@/modules/backoffice/application/ports/admin-payments.reader.port';
import type { Page } from '@/modules/backoffice/application/ports/admin-weddings.reader.port';
import type { WeddingRefundState } from '@/modules/billing/domain/refunds/refund-preview';
import type { PaymentsCsvRow } from '@/modules/backoffice/domain/payments-csv';

const PAGE_SIZE = 50;
const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] ?? '';
/** "P-0431": o código curto, sequencial (RN03). */
export const paymentCode = (shortCode: number) => `P-${String(shortCode).padStart(4, '0')}`;

const ROW_SELECT = {
  id: true,
  shortCode: true,
  weddingId: true,
  kind: true,
  amountCents: true,
  method: true,
  status: true,
  appliedAt: true,
  refundOrigin: true,
  installments: true,
  monthsCovered: true,
  createdAt: true,
  paidAt: true,
  wedding: {
    select: { partners: { orderBy: { slot: 'asc' }, select: { displayName: true } } },
  },
} satisfies Prisma.PaymentSelect;

type RowSource = Prisma.PaymentGetPayload<{ select: typeof ROW_SELECT }>;

function toRow(payment: RowSource): AdminPaymentRow {
  const partners = payment.wedding.partners;
  return {
    id: payment.id,
    code: paymentCode(payment.shortCode),
    weddingId: payment.weddingId,
    coupleNames: partners.length ? partners.map((p) => firstName(p.displayName)).join(' & ') : null,
    kind: payment.kind,
    amountCents: payment.amountCents,
    method: payment.method,
    status: payment.status,
    applied: payment.appliedAt !== null,
    refundOrigin: payment.refundOrigin,
    installments: payment.installments,
    monthsCovered: payment.monthsCovered,
    createdAt: payment.createdAt,
    paidAt: payment.paidAt,
  };
}

const isDeleted = (referrer: { user: { status: string } }) => referrer.user.status === 'deleted';

const referrerName = (referrer: {
  user: { name: string | null };
  planner: { creditName: string | null } | null;
}) => referrer.planner?.creditName ?? referrer.user.name ?? '';

/** Pela conexão do backoffice (decisão 180(5)). */
@Injectable()
export class PrismaAdminPaymentsReader implements AdminPaymentsReader {
  constructor(private readonly db: BackofficePrismaService) {}

  /**
   * O período e a ordem pela mesma data: a do pagamento, ou a da criação sem
   * pagamento (RN03; decisão 419(2)), com o id no desempate. Em SQL porque o
   * Prisma não ordena por expressão; o índice é o idx_payments_effective_date.
   */
  async list(query: AdminPaymentQuery): Promise<Page<AdminPaymentRow>> {
    const date = Prisma.sql`COALESCE(paid_at, created_at)`;
    const filters = [
      Prisma.sql`TRUE`,
      ...(query.status ? [Prisma.sql`status = ${query.status}::payment_status`] : []),
      ...(query.kind ? [Prisma.sql`kind = ${query.kind}::payment_kind`] : []),
      ...(query.method ? [Prisma.sql`method = ${query.method}::payment_method`] : []),
      ...(query.from ? [Prisma.sql`${date} >= ${query.from}::timestamptz`] : []),
      ...(query.to ? [Prisma.sql`${date} <= ${query.to}::timestamptz`] : []),
    ];
    const where = Prisma.join(filters, ' AND ');
    const [[{ total }], ordered] = await Promise.all([
      this.db.$queryRaw<[{ total: number }]>`
        SELECT count(*)::int AS total FROM payments WHERE ${where}`,
      this.db.$queryRaw<{ id: string }[]>`
        SELECT id FROM payments WHERE ${where}
        ORDER BY ${date} DESC, id DESC
        LIMIT ${PAGE_SIZE} OFFSET ${(query.page - 1) * PAGE_SIZE}`,
    ]);
    const ids = ordered.map(({ id }) => id);
    const payments = await this.db.payment.findMany({
      where: { id: { in: ids } },
      select: ROW_SELECT,
    });
    const byId = new Map(payments.map((payment) => [payment.id, payment]));
    return {
      items: ids.flatMap((id) => {
        const payment = byId.get(id);
        return payment ? [toRow(payment)] : [];
      }),
      page: query.page,
      pageSize: PAGE_SIZE,
      total,
    };
  }

  detail({ paymentId }: { paymentId: string }): ReturnType<AdminPaymentsReader['detail']> {
    return this.snapshot(async (tx) => {
      const payment = await this.detailIn({ tx, paymentId });
      if (!payment) return null;
      const refundState = await this.refundStateIn({ tx, weddingId: payment.weddingId });
      return { payment, refundState };
    });
  }

  private async detailIn({
    tx,
    paymentId,
  }: {
    tx: Prisma.TransactionClient;
    paymentId: string;
  }): Promise<AdminPaymentDetail | null> {
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      select: {
        ...ROW_SELECT,
        periodStart: true,
        periodEnd: true,
        activationListCents: true,
        monthlyListCents: true,
        capDiscountCents: true,
        referralDiscountCents: true,
        pixDiscountCents: true,
        installmentInterestCents: true,
        gatewayFeeCents: true,
        netCents: true,
        payerTaxIdLast4: true,
        gatewayPaymentId: true,
        appliedByAdminAt: true,
        refundRequestedAt: true,
        refundReason: true,
        refundAttempts: true,
        refundLastError: true,
        refundFailedAt: true,
        refundedAt: true,
        refundedOutsideGateway: true,
        disputedAt: true,
        disputeDeadline: true,
        commissions: {
          orderBy: { installmentNumber: 'asc' },
          select: {
            id: true,
            paymentId: true,
            installmentNumber: true,
            baseAmountCents: true,
            availableAt: true,
            receivedAt: true,
            payoutId: true,
            amountCents: true,
            ratePercent: true,
            status: true,
            referrer: {
              select: {
                id: true,
                user: { select: { name: true, status: true } },
                planner: { select: { creditName: true } },
              },
            },
          },
        },
        wedding: {
          select: {
            partners: { orderBy: { slot: 'asc' }, select: { displayName: true } },
            referrer: {
              select: {
                id: true,
                user: { select: { name: true, status: true } },
                planner: { select: { creditName: true } },
              },
            },
          },
        },
      },
    });
    if (!payment) return null;
    // O motivo do Admin fica no log (o refundReason é o texto do casal).
    const adminReason =
      payment.refundOrigin === 'admin' || payment.refundOrigin === 'manual'
        ? ((
            (
              await tx.applicationLog.findFirst({
                where: {
                  entityType: 'payment',
                  entityId: paymentId,
                  action: { in: ['payment.refund_requested', 'payment.refund_recorded_manually'] },
                },
                orderBy: { createdAt: 'desc' },
                select: { data: true },
              })
            )?.data as { reason?: string } | null
          )?.reason ?? null)
        : null;
    const [commission] = groupCommissionParts({ rows: payment.commissions, now: new Date() });
    const referrer = commission?.referrer ?? payment.wedding.referrer;
    return {
      ...toRow(payment),
      periodStart: day(payment.periodStart) ?? '',
      periodEnd: day(payment.periodEnd) ?? '',
      activationListCents: payment.activationListCents,
      monthlyListCents: payment.monthlyListCents,
      capDiscountCents: payment.capDiscountCents,
      referralDiscountCents: payment.referralDiscountCents,
      pixDiscountCents: payment.pixDiscountCents,
      installmentInterestCents: payment.installmentInterestCents,
      gatewayFeeCents: payment.gatewayFeeCents,
      netCents: payment.netCents,
      payerTaxIdLast4: payment.payerTaxIdLast4,
      gatewayPaymentId: payment.gatewayPaymentId,
      appliedAt: payment.appliedAt,
      appliedByAdminAt: payment.appliedByAdminAt,
      referrer: referrer
        ? { id: referrer.id, name: referrerName(referrer), accountDeleted: isDeleted(referrer) }
        : null,
      commission: commission
        ? {
            amountCents: commission.amountCents,
            ratePercent: commission.ratePercent,
            status: commission.status,
            parts: commission.parts,
          }
        : null,
      refund: {
        origin: payment.refundOrigin,
        requestedAt: payment.refundRequestedAt,
        reason: payment.refundOrigin === 'couple' ? payment.refundReason : adminReason,
        attempts: payment.refundAttempts,
        lastError: payment.refundLastError,
        failedAt: payment.refundFailedAt,
        refundedAt: payment.refundedAt,
        outsideGateway: payment.refundedOutsideGateway,
      },
      dispute: { disputedAt: payment.disputedAt, deadline: day(payment.disputeDeadline) },
    };
  }

  /** As consultas de `work` veem o mesmo instante: o pagamento e a data são gravados juntos. */
  private snapshot<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.db.$transaction(work, { isolationLevel: 'RepeatableRead' });
  }

  private async refundStateIn({
    tx,
    weddingId,
  }: {
    tx: Prisma.TransactionClient;
    weddingId: string;
  }): Promise<WeddingRefundState> {
    const wedding = await tx.wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: {
        timezone: true,
        endDate: true,
        courtesyExtensions: { select: { periodStart: true } },
        payments: {
          select: {
            id: true,
            shortCode: true,
            kind: true,
            status: true,
            method: true,
            monthsCovered: true,
            amountCents: true,
            appliedAt: true,
            paidAt: true,
            periodStart: true,
            periodEnd: true,
            previousEndDate: true,
            refundRequestedAt: true,
            disputeDeadline: true,
            commissions: {
              orderBy: { installmentNumber: 'asc' },
              select: {
                referrerId: true,
                amountCents: true,
                status: true,
                payout: { select: { status: true } },
                adjustments: {
                  where: { reason: { in: ['refund', 'chargeback'] } },
                  select: { id: true },
                },
                referrer: {
                  select: {
                    user: { select: { name: true, status: true } },
                    planner: { select: { creditName: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    const alerts = await tx.alert.findMany({
      where: {
        type: 'gateway_amount_mismatch',
        entityType: 'payment',
        entityId: { in: wedding.payments.map((payment) => payment.id) },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { entityId: true, status: true, data: true },
    });
    return {
      timezone: wedding.timezone,
      endDate: day(wedding.endDate),
      courtesyPeriodStarts: wedding.courtesyExtensions.map((c) => day(c.periodStart) ?? ''),
      payments: wedding.payments.map((payment) => ({
        id: payment.id,
        code: paymentCode(payment.shortCode),
        kind: payment.kind,
        status: payment.status,
        method: payment.method,
        monthsCovered: payment.monthsCovered,
        amountCents: payment.amountCents,
        appliedAt: payment.appliedAt,
        paidAt: payment.paidAt,
        periodStart: day(payment.periodStart) ?? '',
        periodEnd: day(payment.periodEnd) ?? '',
        previousEndDate: day(payment.previousEndDate),
        refundRequestedAt: payment.refundRequestedAt,
        disputeDeadline: day(payment.disputeDeadline),
      })),
      commissions: wedding.payments.flatMap(({ id, commissions }) =>
        commissions.map((commission) => ({
          paymentId: id,
          referrerId: commission.referrerId,
          referrerName: referrerName(commission.referrer),
          referrerNameAccountDeleted: isDeleted(commission.referrer),
          amountCents: commission.amountCents,
          status: commission.status,
          payoutStatus: commission.payout?.status ?? null,
          adjusted: commission.adjustments.length > 0,
        })),
      ),
      mismatches: alerts.flatMap(({ entityId, status, data }) => {
        const received = (data as { chargedCents?: unknown } | null)?.chargedCents;
        return typeof received === 'number'
          ? [{ paymentId: entityId, receivedCents: received, open: status === 'open' }]
          : [];
      }),
    };
  }

  async exportRows({ from, to }: { from: Date; to: Date }): Promise<PaymentsCsvRow[]> {
    const payments = await this.db.payment.findMany({
      where: {
        OR: [{ paidAt: { gte: from, lte: to } }, { refundedAt: { gte: from, lte: to } }],
      },
      orderBy: [{ paidAt: 'asc' }, { shortCode: 'asc' }],
      select: {
        ...ROW_SELECT,
        installmentInterestCents: true,
        gatewayFeeCents: true,
        netCents: true,
        refundedAt: true,
        gatewayPaymentId: true,
      },
    });
    const rows: PaymentsCsvRow[] = [];
    for (const payment of payments) {
      const row = toRow(payment);
      const base = {
        code: row.code,
        coupleNames: row.coupleNames ?? 'Casamento apagado',
        kind: row.kind,
        method: row.method,
        installments: payment.installments,
        status: row.status,
        applied: row.applied,
        gatewayPaymentId: payment.gatewayPaymentId,
      };
      const without = payment.amountCents - payment.installmentInterestCents;
      if (payment.paidAt && payment.paidAt >= from && payment.paidAt <= to)
        rows.push({
          ...base,
          line: 'pagamento',
          amountWithoutInterestCents: without,
          interestCents: payment.installmentInterestCents,
          gatewayFeeCents: payment.gatewayFeeCents,
          netCents: payment.netCents,
          paidAt: payment.paidAt,
          refundedAt: null,
        });
      if (payment.refundedAt && payment.refundedAt >= from && payment.refundedAt <= to)
        rows.push({
          ...base,
          line: 'estorno',
          amountWithoutInterestCents: -without,
          interestCents: -payment.installmentInterestCents,
          // A taxa do gateway não volta (RN05).
          gatewayFeeCents: null,
          netCents: -payment.amountCents,
          paidAt: payment.paidAt,
          refundedAt: payment.refundedAt,
        });
    }
    return rows;
  }

  ofWedding({ weddingId }: { weddingId: string }) {
    return this.snapshot((tx) => this.ofWeddingIn({ tx, weddingId }));
  }

  private async ofWeddingIn({
    tx,
    weddingId,
  }: {
    tx: Prisma.TransactionClient;
    weddingId: string;
  }) {
    const wedding = await tx.wedding.findUnique({
      where: { id: weddingId },
      select: { status: true, endDate: true, eventDate: true, timezone: true },
    });
    if (!wedding) return null;
    const [payments, courtesies] = await Promise.all([
      tx.payment.findMany({
        where: { weddingId, status: { notIn: ['canceled'] } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          ...ROW_SELECT,
          commissions: {
            orderBy: { installmentNumber: 'asc' },
            select: {
              id: true,
              paymentId: true,
              installmentNumber: true,
              baseAmountCents: true,
              availableAt: true,
              receivedAt: true,
              payoutId: true,
              amountCents: true,
              status: true,
              referrer: {
                select: {
                  user: { select: { name: true, status: true } },
                  planner: { select: { creditName: true } },
                },
              },
            },
          },
        },
      }),
      tx.courtesyExtension.findMany({
        where: { weddingId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          months: true,
          createdAt: true,
          newEndDate: true,
          adminUser: { select: { name: true } },
        },
      }),
    ]);
    return {
      refundState: await this.refundStateIn({ tx, weddingId }),
      wedding: {
        status: wedding.status,
        endDate: day(wedding.endDate),
        eventDate: day(wedding.eventDate),
        timezone: wedding.timezone,
      },
      payments: payments.map((payment) => {
        const [commission] = groupCommissionParts({ rows: payment.commissions, now: new Date() });
        return {
          ...toRow(payment),
          commission: commission
            ? {
                amountCents: commission.amountCents,
                status: commission.status,
                parts: commission.parts,
                referrerName: referrerName(commission.referrer),
                referrerNameAccountDeleted: isDeleted(commission.referrer),
              }
            : null,
        };
      }),
      courtesies: courtesies.map((courtesy) => ({
        id: courtesy.id,
        months: courtesy.months,
        createdAt: courtesy.createdAt,
        adminName: courtesy.adminUser?.name ?? null,
        newEndDate: day(courtesy.newEndDate) ?? '',
      })),
    };
  }
}
