import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { BLOCKABLE_PAYOUT_STATUSES } from '@/modules/billing/domain/payouts/commission';
import type {
  LockedCommission,
  LockedReferrer,
  ReferrerAdminStore,
} from '@/modules/backoffice/application/ports/referrer-admin.store.port';

/** Pelo kore_backoffice, na transação corrente (decisão 180(5)). */
@Injectable()
export class PrismaReferrerAdminStore implements ReferrerAdminStore {
  constructor(private readonly transaction: BackofficeTransaction) {}

  private db(): Prisma.TransactionClient {
    return this.transaction.client();
  }

  private async log({
    action,
    entityType,
    entityId,
    adminUserId,
    data,
    now,
  }: {
    action: string;
    entityType: string;
    entityId: string;
    adminUserId: string;
    data: Record<string, unknown>;
    now: Date;
  }): Promise<void> {
    await this.db().applicationLog.create({
      data: {
        createdAt: now,
        action,
        actorKind: 'admin',
        actorUserId: adminUserId,
        entityType,
        entityId,
        data: data as Prisma.InputJsonValue,
      },
    });
  }

  async lockReferrer({ referrerId }: { referrerId: string }): Promise<LockedReferrer | null> {
    const [row] = await this.db().$queryRaw<LockedReferrer[]>`
      SELECT r.id, r.user_id AS "userId", r.status::text AS status, u.status::text AS "userStatus"
      FROM referrers r JOIN users u ON u.id = r.user_id
      WHERE r.id = ${referrerId}::uuid
      FOR UPDATE OF r`;
    return row ?? null;
  }

  async lockCommissionParts({
    commissionId,
  }: {
    commissionId: string;
  }): Promise<LockedCommission[]> {
    const found = await this.db().commission.findUnique({
      where: { id: commissionId },
      select: { referrerId: true, paymentId: true },
    });
    if (!found) return [];
    // G2: Referrer → Payout → Commission. Com o Referrer travado, o payoutId
    // das partes não muda (o pedido e o Pagar também travam o Referrer).
    await this.db()
      .$queryRaw`SELECT id FROM referrers WHERE id = ${found.referrerId}::uuid FOR UPDATE`;
    const payouts = await this.db().$queryRaw<
      { id: string; status: NonNullable<LockedCommission['payoutStatus']> }[]
    >`
      SELECT id, status::text AS status FROM payouts
      WHERE id IN (SELECT payout_id FROM commissions WHERE payment_id = ${found.paymentId}::uuid)
      ORDER BY id FOR UPDATE`;
    // O weddingBlocked é só leitura (o FOR UPDATE trava só a comissão): o
    // bloqueio do casamento trava o Wedding antes do Referrer, e travá-lo aqui
    // inverteria a ordem (G2). Serve ao aviso do modal (decisão 284(3)).
    const rows = await this.db().$queryRaw<Omit<LockedCommission, 'payoutStatus'>[]>`
      SELECT c.id, c.referrer_id AS "referrerId", c.status::text AS status,
             c.amount_cents AS "amountCents", c.available_at AS "availableAt",
             c.received_at AS "receivedAt", c.installment_number AS "installmentNumber",
             c.payout_id AS "payoutId",
             (SELECT w.blocked_at IS NOT NULL FROM weddings w WHERE w.id = c.wedding_id)
               AS "weddingBlocked",
             (SELECT p.status::text FROM payments p WHERE p.id = c.payment_id) AS "paymentStatus"
      FROM commissions c WHERE c.payment_id = ${found.paymentId}::uuid ORDER BY c.id FOR UPDATE`;
    return rows
      .sort((a, b) => a.installmentNumber - b.installmentNumber)
      .map((row) => ({
        ...row,
        payoutStatus: payouts.find(({ id }) => id === row.payoutId)?.status ?? null,
      }));
  }

  async blockReferrer({
    referrer,
    adminUserId,
    reason,
    now,
  }: {
    referrer: LockedReferrer;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<{ heldPayoutIds: string[] }> {
    const tx = this.db();
    await tx.user.update({ where: { id: referrer.userId }, data: { status: 'blocked' } });
    await tx.referrer.update({ where: { id: referrer.id }, data: { status: 'blocked' } });
    // As sessões caem (decisão 68).
    await tx.session.updateMany({
      where: { userId: referrer.userId, revokedAt: null },
      data: { revokedAt: now },
    });
    const held = await tx.payout.findMany({
      where: { referrerId: referrer.id, status: 'requested' },
      select: { id: true },
    });
    if (held.length > 0)
      await tx.payout.updateMany({
        where: { id: { in: held.map(({ id }) => id) } },
        data: { status: 'held', holdReason: 'referrer_blocked' },
      });
    await this.log({
      action: 'referrer.blocked',
      entityType: 'referrer',
      entityId: referrer.id,
      adminUserId,
      data: { reason, heldPayoutIds: held.map(({ id }) => id) },
      now,
    });
    return { heldPayoutIds: held.map(({ id }) => id) };
  }

  async unblockReferrer({
    referrer,
    adminUserId,
    reason,
    now,
  }: {
    referrer: LockedReferrer;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<void> {
    const tx = this.db();
    await tx.user.update({ where: { id: referrer.userId }, data: { status: 'active' } });
    await tx.referrer.update({ where: { id: referrer.id }, data: { status: 'active' } });
    await this.log({
      action: 'referrer.unblocked',
      entityType: 'referrer',
      entityId: referrer.id,
      adminUserId,
      data: { reason },
      now,
    });
  }

  async blockCommission({
    parts,
    adminUserId,
    reason,
    now,
  }: {
    parts: readonly LockedCommission[];
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<{ heldPayoutId: string | null }> {
    const tx = this.db();
    await tx.commission.updateMany({
      where: { id: { in: parts.map(({ id }) => id) } },
      data: { status: 'blocked', blockReason: 'admin' },
    });
    let heldPayoutId: string | null = null;
    for (const payoutId of new Set(parts.flatMap((part) => part.payoutId ?? []))) {
      // O repasse pedido fica retido; o já retido (ex.: pix_key_change) troca
      // de motivo e espera o Admin, sem voltar sozinho no fim da troca da chave
      // (Comissões RN03; Repasse RN06 (e), como a decisão 286(a)).
      const held = await tx.payout.updateMany({
        where: { id: payoutId, status: { in: [...BLOCKABLE_PAYOUT_STATUSES] } },
        data: { status: 'held', holdReason: 'commission_blocked' },
      });
      if (held.count > 0) heldPayoutId = payoutId;
    }
    for (const part of parts)
      await this.log({
        action: 'commission.blocked',
        entityType: 'commission',
        entityId: part.id,
        adminUserId,
        data: {
          reason,
          referrerId: part.referrerId,
          amountCents: part.amountCents,
          previousStatus: part.status,
          heldPayoutId: part.payoutId === heldPayoutId ? heldPayoutId : null,
        },
        now,
      });
    return { heldPayoutId };
  }

  async unblockCommission({
    parts,
    adminUserId,
    reason,
    now,
  }: {
    parts: readonly (LockedCommission & { nextStatus: 'pending' | 'available' | 'held' })[];
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<void> {
    for (const part of parts) {
      await this.db().commission.update({
        where: { id: part.id },
        data: { status: part.nextStatus, blockReason: null },
      });
      await this.log({
        action: 'commission.unblocked',
        entityType: 'commission',
        entityId: part.id,
        adminUserId,
        data: {
          reason,
          referrerId: part.referrerId,
          amountCents: part.amountCents,
          status: part.nextStatus,
        },
        now,
      });
    }
  }

  async addAdjustment({
    referrerId,
    amountCents,
    reason,
    adminUserId,
    openAlert,
    now,
  }: {
    referrerId: string;
    amountCents: number;
    reason: string;
    adminUserId: string;
    openAlert: boolean;
    now: Date;
  }): Promise<{ adjustmentId: string }> {
    const tx = this.db();
    const adjustmentId = uuidV7({ now: now.getTime() });
    await tx.commissionAdjustment.create({
      data: {
        id: adjustmentId,
        createdAt: now,
        referrerId,
        amountCents,
        reason: 'manual',
        note: reason,
        createdByUserId: adminUserId,
      },
    });
    await this.log({
      action: 'commission.adjusted',
      entityType: 'referrer',
      entityId: referrerId,
      adminUserId,
      data: { reason, amountCents, adjustmentId },
      now,
    });
    if (openAlert)
      await tx.alert.create({
        data: {
          type: 'manual_adjustment',
          entityType: 'commission_adjustment',
          entityId: adjustmentId,
          data: { referrerId, amountCents, adminUserId },
        },
      });
    return { adjustmentId };
  }

  async correctTaxId({
    referrerId,
    type,
    encrypted,
    hash,
    version,
    adminUserId,
    reason,
    now,
  }: {
    referrerId: string;
    type: 'cpf' | 'cnpj';
    encrypted: string;
    hash: string;
    version: number;
    adminUserId: string;
    reason: string;
    now: Date;
  }): Promise<'ok' | 'in_use'> {
    const tx = this.db();
    const other = await tx.referrer.count({
      // Único só entre os não inativos (Conta RN16): o hash de quem saiu não barra.
      where: { taxIdHash: hash, id: { not: referrerId }, status: { not: 'inactive' } },
    });
    if (other > 0) return 'in_use';
    // O índice único decide a corrida com outro cadastro do mesmo documento.
    const saved = await tx.$executeRaw`
      UPDATE referrers
      SET tax_id_type = ${type}::tax_id_type, tax_id_encrypted = ${encrypted},
          tax_id_hash = ${hash}, tax_id_hash_version = ${version}, updated_at = ${now}
      WHERE id = ${referrerId}::uuid
        AND NOT EXISTS (SELECT 1 FROM referrers o WHERE o.tax_id_hash = ${hash}
                        AND o.id <> ${referrerId}::uuid AND o.status <> 'inactive')`;
    if (saved === 0) return 'in_use';
    // A autoindicação de novo (Comissões RN03; B6-7): as pendentes e disponíveis
    // pagas por este documento ficam bloqueadas, e o repasse pedido ou já retido,
    // retido por commission_blocked.
    // G2: os repasses abertos dela antes das comissões.
    await tx.$queryRaw`
      SELECT id FROM payouts WHERE referrer_id = ${referrerId}::uuid
        AND status IN ('requested', 'held') FOR UPDATE`;
    const blocked = await tx.$queryRaw<{ id: string; payout_id: string | null }[]>`
      UPDATE commissions c
      SET status = 'blocked', block_reason = 'self_referral', updated_at = ${now}
      FROM payments p
      WHERE p.id = c.payment_id AND c.referrer_id = ${referrerId}::uuid
        AND c.status IN ('pending', 'available') AND p.payer_tax_id_hash = ${hash}
        -- A do repasse em processamento ou pago segue com ele (Repasse B6-4).
        AND (c.payout_id IS NULL OR EXISTS (
          SELECT 1 FROM payouts o
          WHERE o.id = c.payout_id
            AND o.status::text IN (${Prisma.join([...BLOCKABLE_PAYOUT_STATUSES])})))
      RETURNING c.id, c.payout_id`;
    const payoutIds = [...new Set(blocked.map((row) => row.payout_id).filter((id) => id !== null))];
    // O retido (ex.: pix_key_change) também passa a commission_blocked (Repasse RN06 (e)).
    if (payoutIds.length > 0)
      await tx.payout.updateMany({
        where: { id: { in: payoutIds }, status: { in: [...BLOCKABLE_PAYOUT_STATUSES] } },
        data: { status: 'held', holdReason: 'commission_blocked' },
      });
    await this.log({
      action: 'referrer.tax_id_corrected',
      entityType: 'referrer',
      entityId: referrerId,
      adminUserId,
      data: {
        reason,
        taxIdType: type,
        selfReferralCommissionIds: blocked.map((row) => row.id),
      },
      now,
    });
    return 'ok';
  }
}
