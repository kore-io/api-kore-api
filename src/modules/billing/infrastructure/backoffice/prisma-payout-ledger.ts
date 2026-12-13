import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@/generated/prisma/client';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type { PixKeyType } from '@/shared/kernel/pix/pix-key';
import type {
  LockedPayout,
  PayoutLedger,
} from '@/modules/billing/application/ports/payout-ledger.port';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';

const CLOSING_EMAIL_CONTEXT = { table: 'referrers', column: 'closing_email_encrypted' };

/** As escritas do repasse, na transação corrente do backoffice (fora da RLS). */
@Injectable()
export class PrismaPayoutLedger implements PayoutLedger {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
  ) {}

  private db(): Prisma.TransactionClient {
    return this.transaction.client();
  }

  async lock({ payoutId }: { payoutId: string }): Promise<LockedPayout | null> {
    const target = await this.db().payout.findUnique({
      where: { id: payoutId },
      select: { referrerId: true },
    });
    if (!target) return null;
    const [referrer] = await this.db().$queryRaw<
      { user_id: string; status: LockedPayout['referrerStatus'] }[]
    >`SELECT user_id::text, status::text AS status FROM referrers
      WHERE id = ${target.referrerId}::uuid FOR UPDATE`;
    const [payout] = await this.db().$queryRaw<
      {
        status: LockedPayout['status'];
        is_closing: boolean;
        amount_cents: number;
        external_ref: string;
        key_type: PixKeyType;
        key_encrypted: string;
        last_error: string | null;
        transfer_accepted_at: Date | null;
      }[]
    >`SELECT p.status::text AS status, p.is_closing, p.amount_cents, p.external_ref, p.last_error,
             p.transfer_accepted_at,
             k.key_type::text AS key_type, k.key_encrypted
      FROM payouts p JOIN referrer_pix_keys k ON k.id = p.pix_key_id
      WHERE p.id = ${payoutId}::uuid FOR UPDATE OF p`;
    const [items] = await this.db().$queryRaw<{ cents: number; held: number }[]>`
      SELECT (COALESCE((SELECT sum(c.amount_cents) FROM commissions c
                        WHERE c.payout_id = ${payoutId}::uuid AND c.status <> 'reversed'), 0)
            + COALESCE((SELECT sum(a.amount_cents) FROM commission_adjustments a
                        WHERE a.payout_id = ${payoutId}::uuid), 0))::int AS cents,
             (SELECT count(*) FROM commissions c
              WHERE c.payout_id = ${payoutId}::uuid AND c.status IN ('blocked', 'held'))::int AS held`;
    const pending = await this.db().referrerPixKey.count({
      where: { referrerId: target.referrerId, status: 'pending_activation' },
    });
    return {
      id: payoutId,
      status: payout.status,
      amountCents: payout.amount_cents,
      externalRef: payout.external_ref,
      referrerId: target.referrerId,
      referrerUserId: referrer.user_id,
      referrerStatus: referrer.status,
      isClosing: payout.is_closing,
      pixKeyChangePending: pending > 0,
      itemsCents: items.cents,
      heldCommissions: items.held,
      pixKey: { type: payout.key_type, encrypted: payout.key_encrypted },
      lastError: payout.last_error,
      transferAcceptedAt: payout.transfer_accepted_at,
    };
  }

  async markProcessing({
    payoutId,
    paidByUserId,
    idempotencyKey,
    now,
  }: {
    payoutId: string;
    paidByUserId: string;
    idempotencyKey: string;
    now: Date;
  }): Promise<void> {
    const payout = await this.db().payout.update({
      where: { id: payoutId },
      data: {
        status: 'processing',
        processingAt: now,
        paidByUserId,
        lastError: null,
        transferAcceptedAt: null,
      },
      select: { amountCents: true, referrerId: true },
    });
    await this.db().applicationLog.create({
      data: {
        createdAt: now,
        action: 'payout.processing',
        actorKind: 'admin',
        actorUserId: paidByUserId,
        entityType: 'payout',
        entityId: payoutId,
        data: { amountCents: payout.amountCents, referrerId: payout.referrerId, idempotencyKey },
      },
    });
  }

  async markPaid({
    payoutId,
    transferId,
    now,
  }: {
    payoutId: string;
    transferId: string;
    now: Date;
  }): Promise<void> {
    await this.db().payout.update({
      where: { id: payoutId },
      data: { status: 'paid', paidAt: now, gatewayTransferId: transferId, lastError: null },
    });
    // B6-4: a comissão estornada durante o Pix foi paga; o ajuste negativo
    // abate o próximo repasse (Comissões RN05), uma vez só.
    const refunded = await this.db().$queryRaw<
      { id: string; referrer_id: string; amount_cents: number; chargeback: boolean }[]
    >`SELECT c.id::text, c.referrer_id::text, c.amount_cents,
             p.refund_origin = 'chargeback' AS chargeback
      FROM commissions c JOIN payments p ON p.id = c.payment_id
      WHERE c.payout_id = ${payoutId}::uuid AND c.status IN ('available', 'held')
        AND p.status = 'refunded'
        AND NOT EXISTS (SELECT 1 FROM commission_adjustments a
                        WHERE a.commission_id = c.id AND a.reason IN ('refund', 'chargeback'))`;
    if (refunded.length > 0)
      await this.db().commissionAdjustment.createMany({
        data: refunded.map((row, index) => ({
          id: uuidV7({ now: now.getTime() + index }),
          createdAt: now,
          referrerId: row.referrer_id,
          commissionId: row.id,
          amountCents: -row.amount_cents,
          reason: row.chargeback ? ('chargeback' as const) : ('refund' as const),
        })),
      });
    // Também a retida (pedido de reembolso ou contestação durante o Pix): no
    // repasse em processamento, vale a RN05 (B6-4), e ela foi paga.
    await this.db().commission.updateMany({
      where: { payoutId, status: { in: ['available', 'held'] } },
      data: { status: 'paid', paidAt: now },
    });
    // De quem já saiu, o e-mail guardado sai com o pago de fato, se não sobrou saldo nem
    // repasse aberto (484(4) e 499(3)); a falha e a recusa deixam como está.
    await this.db().$executeRaw`
      SELECT drop_settled_closing_email(p.referrer_id, ${now}::timestamptz)
      FROM payouts p WHERE p.id = ${payoutId}::uuid`;
  }

  async markFailed({
    payoutId,
    reason,
    now,
  }: {
    payoutId: string;
    reason: string;
    now: Date;
  }): Promise<void> {
    await this.db().payout.update({
      where: { id: payoutId },
      data: {
        status: 'requested',
        processingAt: null,
        paidByUserId: null,
        lastError: reason,
        transferAcceptedAt: null,
      },
    });
    // B6-4: com o Pix falho, a comissão estornada durante ele vira reversed;
    // o trigger payout_follows_commission retém o repasse (RN06 (a)).
    await this.db().$executeRaw`
      UPDATE commissions c SET status = 'reversed', reversed_at = ${now}, updated_at = ${now}
      FROM payments p
      WHERE p.id = c.payment_id AND c.payout_id = ${payoutId}::uuid
        AND c.status IN ('available', 'held') AND p.status = 'refunded'`;
    // Uma comissão ainda retida (a contestação ou o reembolso em curso) deixa o
    // repasse retido, como se tivesse retido em solicitado (RN06; decisão 247(3)).
    await this.db().$executeRaw`
      UPDATE payouts SET status = 'held', updated_at = ${now},
        hold_reason = CASE WHEN EXISTS (
            SELECT 1 FROM commissions c JOIN payments p ON p.id = c.payment_id
            WHERE c.payout_id = ${payoutId}::uuid AND c.status = 'held' AND p.status = 'disputed')
          THEN 'dispute'::payout_hold_reason ELSE 'refund'::payout_hold_reason END
      WHERE id = ${payoutId}::uuid AND status = 'requested'
        AND EXISTS (SELECT 1 FROM commissions c
                    WHERE c.payout_id = ${payoutId}::uuid AND c.status = 'held')`;
    // Decisão 290(3): na volta, a comissão de casamento bloqueado (que no
    // processamento seguia o Pix) vira blocked/wedding_blocked, e o repasse fica
    // retido pelo motivo (f) (286(a)): nunca é paga sem o Admin. O log
    // commission.blocked sai pelo trigger, com ator system. Decisão 444(5) (296(3)):
    // a comissão que o Admin desbloqueou depois do bloqueio do casamento não volta
    // a bloquear; a decisão do Admin prevalece (o commission.unblocked é posterior
    // ao blocked_at do casamento).
    const blocked = await this.db().$executeRaw`
      UPDATE commissions c
      SET status = 'blocked', block_reason = 'wedding_blocked', updated_at = ${now}
      FROM weddings w
      WHERE w.id = c.wedding_id AND w.blocked_at IS NOT NULL
        AND c.payout_id = ${payoutId}::uuid AND c.status IN ('pending', 'available')
        AND NOT EXISTS (
          SELECT 1 FROM application_logs l
          WHERE l.action = 'commission.unblocked' AND l.entity_type = 'commission'
            AND l.entity_id = c.id::text
            AND l.created_at >= w.blocked_at)`;
    if (blocked > 0)
      await this.db().payout.updateMany({
        where: { id: payoutId, status: { in: ['requested', 'held'] } },
        data: { status: 'held', holdReason: 'commission_blocked' },
      });
  }

  async paidWithKey({
    payoutId,
    idempotencyKey,
  }: {
    payoutId: string;
    idempotencyKey: string;
  }): Promise<boolean> {
    const count = await this.db().applicationLog.count({
      where: {
        action: 'payout.processing',
        entityType: 'payout',
        entityId: payoutId,
        data: { path: ['idempotencyKey'], equals: idempotencyKey },
      },
    });
    return count > 0;
  }

  async recordRetry({
    payoutId,
    adminUserId,
    gatewayStatus,
    result,
    now,
  }: {
    payoutId: string;
    adminUserId: string;
    gatewayStatus: string;
    result: string;
    now: Date;
  }): Promise<void> {
    const payout = await this.db().payout.findUniqueOrThrow({
      where: { id: payoutId },
      select: { amountCents: true, referrerId: true },
    });
    await this.db().applicationLog.create({
      data: {
        createdAt: now,
        action: 'payout.retried',
        actorKind: 'admin',
        actorUserId: adminUserId,
        entityType: 'payout',
        entityId: payoutId,
        data: {
          amountCents: payout.amountCents,
          referrerId: payout.referrerId,
          gatewayStatus,
          result,
        },
      },
    });
  }

  async markStuck({
    payoutId,
    error,
  }: {
    payoutId: string;
    error: string;
    now: Date;
  }): Promise<void> {
    await this.db().payout.update({ where: { id: payoutId }, data: { lastError: error } });
  }

  async markAccepted({
    payoutId,
    acceptedAt,
  }: {
    payoutId: string;
    acceptedAt: Date;
  }): Promise<void> {
    await this.db().payout.update({
      where: { id: payoutId },
      data: { transferAcceptedAt: acceptedAt, lastError: null },
    });
  }

  async resolveFailedAlert({ payoutId, now }: { payoutId: string; now: Date }): Promise<void> {
    const resolved = await this.db().$queryRaw<{ id: string; wedding_id: string | null }[]>`
      UPDATE alerts SET status = 'resolved', resolved_at = ${now}
      WHERE type = 'payout_failed' AND entity_type = 'payout' AND entity_id = ${payoutId}
        AND status = 'open'
      RETURNING id::text, wedding_id::text`;
    if (resolved.length === 0) return;
    await this.db().applicationLog.createMany({
      data: resolved.map(({ id, wedding_id: weddingId }) => ({
        createdAt: now,
        action: 'alert.resolved',
        actorKind: 'system' as const,
        entityType: 'alert',
        entityId: id,
        // O do alerta: vazio hoje, porque o repasse pode juntar vários casamentos.
        weddingId,
        data: { type: 'payout_failed', payoutId },
      })),
    });
  }

  async openFailedAlert({ payoutId, reason }: { payoutId: string; reason: string }): Promise<void> {
    await this.db().$executeRaw`
      INSERT INTO alerts (id, type, entity_type, entity_id, data)
      VALUES (${uuidV7()}::uuid, 'payout_failed', 'payout', ${payoutId},
              ${JSON.stringify({ reason })}::jsonb)
      ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open'
      DO UPDATE SET data = EXCLUDED.data`;
  }

  async hasOpenFailedAlert({ payoutId }: { payoutId: string }): Promise<boolean> {
    const alert = await this.db().alert.findFirst({
      where: { type: 'payout_failed', entityType: 'payout', entityId: payoutId, status: 'open' },
      select: { id: true },
    });
    return alert !== null;
  }

  async processingPayoutIds({ payoutId }: { payoutId?: string }): Promise<string[]> {
    const rows = await this.db().payout.findMany({
      where: { status: 'processing', ...(payoutId ? { id: payoutId } : {}) },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async payoutIdByReference({ externalRef }: { externalRef: string }): Promise<string | null> {
    const payout = await this.db().payout.findUnique({
      where: { externalRef },
      select: { id: true },
    });
    return payout?.id ?? null;
  }

  async recipient({ userId }: { userId: string }): Promise<{
    email: string | null;
    firstName: string | null;
    accountClosed: boolean;
  }> {
    const user = await this.db().user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        email: true,
        name: true,
        status: true,
        referrer: { select: { status: true, closingEmailEncrypted: true } },
      },
    });
    const kept = user.referrer?.closingEmailEncrypted;
    // A conta em lápide não tem e-mail: usa o guardado para o encerramento, se ainda houver.
    // Um e-mail que não decifra não derruba o repasse: o aviso é que não sai.
    const email =
      user.email ??
      (kept
        ? await this.cipher
            .decrypt({ ciphertext: kept, context: CLOSING_EMAIL_CONTEXT })
            .catch(() => null)
        : null);
    return {
      email,
      firstName: user.name?.trim().split(/\s+/)[0] || null,
      accountClosed: user.status === 'deleted' || user.referrer?.status === 'inactive',
    };
  }

  async closingPayoutToCome({
    referrerId,
    now,
  }: {
    referrerId: string;
    now: Date;
  }): Promise<boolean> {
    const [row] = await this.db().$queryRaw<{ state: string; balance: number }[]>`
      SELECT state, balance_cents AS balance
      FROM referrer_closing_state(${referrerId}::uuid, ${now}::timestamptz)`;
    // O saldo positivo é o das partes que entraram entre a criação deste repasse e o Pix dele.
    return (
      row.state === 'waiting_installments' || row.state === 'waiting_commissions' || row.balance > 0
    );
  }
}
