import { Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type {
  ClosingPixKeyStore,
  ClosingReferrer,
  ClosingState,
  ClosingStateName,
} from '@/modules/backoffice/application/ports/closing-pix-key.store.port';

/** Na transação corrente da BackofficeTransaction (kore_backoffice). */
@Injectable()
export class PrismaClosingPixKeyStore implements ClosingPixKeyStore {
  constructor(private readonly transaction: BackofficeTransaction) {}

  private db() {
    return this.transaction.client();
  }

  async lock({ referrerId }: { referrerId: string }): Promise<ClosingReferrer | null> {
    const [row] = await this.db().$queryRaw<
      { id: string; tax_id_type: 'cpf' | 'cnpj' | null; tax_id_hash: string | null }[]
    >`SELECT id::text AS id, tax_id_type::text AS tax_id_type, tax_id_hash
      FROM referrers WHERE id = ${referrerId}::uuid FOR UPDATE`;
    if (!row) return null;
    const open = await this.db().payout.count({
      where: { referrerId, status: { in: ['requested', 'held', 'processing'] } },
    });
    return {
      id: row.id,
      taxIdType: row.tax_id_type,
      taxIdHash: row.tax_id_hash,
      openPayout: open > 0,
    };
  }

  async state({ referrerId, now }: { referrerId: string; now: Date }): Promise<ClosingState> {
    const [row] = await this.db().$queryRaw<
      {
        state: ClosingStateName;
        reason: ClosingState['reason'];
        balance_cents: number;
        since: Date | null;
      }[]
    >`SELECT state, reason, balance_cents, since
      FROM referrer_closing_state(${referrerId}::uuid, ${now}::timestamptz)`;
    return {
      state: row.state,
      reason: row.reason,
      balanceCents: row.balance_cents,
      since: row.since,
    };
  }

  async setKey({
    referrerId,
    keyType,
    encrypted,
    hash,
    masked,
    adminUserId,
    reason,
    now,
  }: Parameters<ClosingPixKeyStore['setKey']>[0]): Promise<void> {
    // A que valia fica substituída (a chave ativa é uma só); a nova vale já.
    await this.db().referrerPixKey.updateMany({
      where: { referrerId, status: 'active' },
      data: { status: 'replaced', replacedAt: now },
    });
    // Uma troca ainda esperando (de antes do pedido) também cai: o Admin decidiu a chave.
    await this.db().referrerPixKey.updateMany({
      where: { referrerId, status: { in: ['pending_confirmation', 'pending_activation'] } },
      data: { status: 'canceled', canceledAt: now, confirmTokenHash: null },
    });
    await this.db().referrerPixKey.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        referrerId,
        keyType: keyType as never,
        keyEncrypted: encrypted,
        keyHash: hash,
        keyMasked: masked,
        status: 'active',
        confirmedAt: now,
        activeFrom: now,
      },
    });
    await this.db().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action: 'referrer.closing_pix_key_set',
        actorKind: 'admin',
        actorUserId: adminUserId,
        entityType: 'referrer',
        entityId: referrerId,
        data: { reason },
      },
    });
    // O encerramento volta a ser olhado pela rotina (a espera recomeça se ainda houver conferência).
    await this.db().referrer.update({
      where: { id: referrerId },
      data: { closingHeldSince: null },
    });
  }

  async logChecksFailed({
    referrerId,
    adminUserId,
    now,
  }: {
    referrerId: string;
    adminUserId: string;
    now: Date;
  }): Promise<void> {
    await this.db().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action: 'referrer.closing_pix_key_checks_failed',
        actorKind: 'admin',
        actorUserId: adminUserId,
        entityType: 'referrer',
        entityId: referrerId,
        data: {},
      },
    });
  }
}
