import { Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type {
  ClosingOutcome,
  ClosingPayoutStore,
} from '@/modules/billing/application/ports/closing-payout.store.port';

/** Pela conexão do backoffice: a rotina atravessa os indicadores; a função do banco decide. */
@Injectable()
export class PrismaClosingPayoutStore implements ClosingPayoutStore {
  constructor(private readonly transaction: BackofficeTransaction) {}

  private db() {
    return this.transaction.client();
  }

  async candidateIds(): Promise<string[]> {
    const rows = await this.db().$queryRaw<{ id: string }[]>`
      SELECT r.id::text AS id FROM referrers r
      WHERE r.status = 'inactive'
        AND (EXISTS (SELECT 1 FROM commissions c
                     WHERE c.referrer_id = r.id
                       AND (c.status IN ('pending', 'held', 'blocked')
                            OR (c.status = 'available' AND c.payout_id IS NULL)))
             OR EXISTS (SELECT 1 FROM commission_adjustments a
                        WHERE a.referrer_id = r.id AND a.payout_id IS NULL)
             OR EXISTS (SELECT 1 FROM payouts p
                        WHERE p.referrer_id = r.id AND p.status IN ('requested', 'held', 'processing'))
             -- O e-mail guardado de quem já não tem o que receber: a rotina o apaga.
             OR r.closing_email_encrypted IS NOT NULL)
      ORDER BY r.id`;
    return rows.map((row) => row.id);
  }

  async close({
    referrerId,
    payoutId,
    idempotencyKey,
    externalRef,
    now,
  }: {
    referrerId: string;
    payoutId: string;
    idempotencyKey: string;
    externalRef: string;
    now: Date;
  }): Promise<ClosingOutcome> {
    const [row] = await this.db().$queryRaw<
      { result: string; reason: string | null; balance_cents: number; payout_id: string | null }[]
    >`SELECT result, reason, balance_cents, payout_id::text AS payout_id
      FROM close_referrer_balance(${referrerId}::uuid, ${payoutId}::uuid,
        ${idempotencyKey}::uuid, ${externalRef}, ${now}::timestamptz)`;
    switch (row.result) {
      case 'created':
        return { result: 'created', payoutId: row.payout_id!, amountCents: row.balance_cents };
      case 'written_off':
        return { result: 'written_off', amountCents: row.balance_cents };
      case 'checking':
        return {
          result: 'checking',
          reason: row.reason as 'open_payout' | 'recent_pix_key' | 'rejected_payout',
          amountCents: row.balance_cents,
        };
      case 'no_pix_key':
        return { result: 'no_pix_key', amountCents: row.balance_cents };
      default:
        return {
          result: row.result as
            | 'waiting_commissions'
            | 'waiting_installments'
            | 'created_open'
            | 'empty'
            | 'paid'
            | 'not_closing',
        };
    }
  }

  async log({
    action,
    entityType,
    entityId,
    data,
    now,
  }: Parameters<ClosingPayoutStore['log']>[0]): Promise<void> {
    await this.db().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action,
        actorKind: 'system',
        entityType,
        entityId,
        data: data as never,
      },
    });
  }
}
