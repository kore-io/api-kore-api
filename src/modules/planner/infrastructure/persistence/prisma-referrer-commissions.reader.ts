import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type { ReferrerCommissionsReader } from '@/modules/planner/application/ports/referrer-commissions-reader.port';
import type { AdjustmentRow, CommissionRow } from '@/modules/planner/domain/commissions';

@Injectable()
export class PrismaReferrerCommissionsReader implements ReferrerCommissionsReader {
  constructor(private readonly tenant: TenantTransaction) {}

  async list(): Promise<CommissionRow[]> {
    const rows = await this.tenant.client().$queryRaw<
      {
        id: string;
        wedding_id: string;
        wedding_purged: boolean;
        partner1_name: string | null;
        partner2_name: string | null;
        clickable: boolean;
        payment_kind: CommissionRow['paymentKind'];
        base_amount_cents: number;
        amount_cents: number;
        rate_percent: number;
        status: CommissionRow['status'];
        available_at: Date;
        paid_at: Date | null;
        created_at: Date;
        payout_id: string | null;
        block_reason: CommissionRow['blockReason'];
        hold_reason: CommissionRow['holdReason'];
        referral_source: CommissionRow['referralSource'];
        payment_id: string;
        installment_number: number;
        received_at: Date | null;
      }[]
    >`SELECT * FROM referrer_commissions()`;
    return rows.map((row) => ({
      id: row.id,
      paymentId: row.payment_id,
      installmentNumber: row.installment_number,
      receivedAt: row.received_at,
      weddingId: row.wedding_id,
      weddingPurged: row.wedding_purged,
      partnerNames: row.wedding_purged ? null : [row.partner1_name ?? '', row.partner2_name ?? ''],
      clickable: row.clickable,
      paymentKind: row.payment_kind,
      referralSource: row.referral_source,
      baseAmountCents: row.base_amount_cents,
      amountCents: row.amount_cents,
      ratePercent: row.rate_percent,
      status: row.status,
      availableAt: row.available_at,
      paidAt: row.paid_at,
      createdAt: row.created_at,
      payoutId: row.payout_id,
      blockReason: row.block_reason,
      holdReason: row.hold_reason,
    }));
  }

  async adjustments(): Promise<AdjustmentRow[]> {
    const adjustments = await this.tenant.client().commissionAdjustment.findMany({
      select: {
        id: true,
        reason: true,
        createdAt: true,
        amountCents: true,
        commissionId: true,
        payoutId: true,
        payout: { select: { status: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return adjustments.map(({ payout, ...adjustment }) => ({
      ...adjustment,
      payoutStatus: payout?.status ?? null,
    }));
  }

  /** Os repasses pagos da própria pessoa indicadora ("em 3 repasses"; RLS por referrerId). */
  paidPayouts(): Promise<number> {
    return this.tenant.client().payout.count({ where: { status: 'paid' } });
  }
}
