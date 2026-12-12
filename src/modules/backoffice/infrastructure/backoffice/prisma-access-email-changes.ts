import { Injectable } from '@nestjs/common';
import type { Prisma } from '@/generated/prisma/client';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import type {
  AccessEmailChangeInput,
  AccessEmailChangeResult,
  AccessEmailChanges,
  ReferrerAccessEmailChangeInput,
  UnlockResult,
} from '@/modules/backoffice/application/ports/access-email-changes.port';
import {
  FAILED_CHECKS_WINDOW_MS,
  STAFF_DAILY_ATTEMPTS,
  UNLOCK_INTERVAL_MS,
  WEDDING_FAILED_CHECKS_LIMIT,
  brasiliaDay,
  failedChecksLockedUntil,
  normalizeLast4,
  repeatChangeAdminOnlyUntil,
} from '@/modules/backoffice/domain/access-email-change';
import { maskEmail } from '@/shared/kernel/text/mask-email';
import type { StaffMember } from '@/modules/backoffice/domain/staff';
import { activeEmail } from '@/shared/kernel/account/active-email';

export const ACCESS_EMAIL_CHANGED_ACTION = 'user.access_email_changed';
export const ACCESS_EMAIL_CHECKS_FAILED_ACTION = 'user.access_email_checks_failed';
export const ACCESS_EMAIL_UNLOCKED_ACTION = 'admin.access_email_unlocked';

type Tx = Prisma.TransactionClient;
type LogReader = Pick<Tx, 'applicationLog'>;

/** Onde a trava vale: o casamento (pessoas donas) ou a pessoa indicadora. */
export type AccessChangeScope = { weddingId: string } | { referrerId: string };

/** O log da pessoa indicadora não tem casamento: é achado pela entidade. */
const scopeWhere = (scope: AccessChangeScope) =>
  'weddingId' in scope
    ? { weddingId: scope.weddingId }
    : { entityType: 'referrer', entityId: scope.referrerId };

/**
 * As conferências erradas das últimas 24 h, depois da última liberação, da mais
 * antiga (decisão 253(1)). A troca e os detalhes no Admin contam igual.
 */
export async function recentFailedChecks({
  db,
  now,
  ...scope
}: AccessChangeScope & { db: LogReader; now: Date }): Promise<Date[]> {
  const windowStart = new Date(now.getTime() - FAILED_CHECKS_WINDOW_MS);
  const lastUnlock = await lastUnlockAt({ db, scope });
  const since = lastUnlock && lastUnlock > windowStart ? lastUnlock : windowStart;
  const rows = await db.applicationLog.findMany({
    where: {
      ...scopeWhere(scope),
      action: ACCESS_EMAIL_CHECKS_FAILED_ACTION,
      createdAt: { gt: since },
    },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  return rows.map((row) => row.createdAt);
}

async function lastUnlockAt({ db, scope }: { db: LogReader; scope: AccessChangeScope }) {
  const row = await db.applicationLog.findFirst({
    where: { ...scopeWhere(scope), action: ACCESS_EMAIL_UNLOCKED_ACTION },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  return row?.createdAt ?? null;
}

/** Pela conexão do backoffice (decisão 180(5)). */
@Injectable()
export class PrismaAccessEmailChanges implements AccessEmailChanges {
  constructor(private readonly transaction: BackofficeTransaction) {}

  change(input: AccessEmailChangeInput): Promise<AccessEmailChangeResult> {
    const { staff, weddingId, userId, now } = input;
    return this.transaction.run(async (tx): Promise<AccessEmailChangeResult> => {
      // Uma troca por atendente de cada vez, antes da trava do Wedding: a
      // contagem do dia não é furada por pedidos em paralelo (decisão 253(1)).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`access_email:${staff.userId}`}, 0))`;
      // O endereço novo, antes das linhas: a mesma ordem da troca própria e a
      // trava que o login desse e-mail espera (Conta RN03).
      await tx.$queryRaw`SELECT 1 FROM lock_login_email(${input.newEmail}::citext)`;
      // O casamento do contexto e todos em que a pessoa é dona, em ordem de id:
      // a troca derruba o pedido da chave Pix em cada um (Chave Pix do casal RN05).
      const weddings = await tx.$queryRaw<{ id: string; current: boolean }[]>`
        SELECT id::text, id = ${weddingId}::uuid AS current FROM weddings
        WHERE status <> 'purged'
          AND (id = ${weddingId}::uuid OR id IN (
            SELECT wedding_id FROM memberships
            WHERE user_id = ${userId}::uuid AND role = 'owner' AND removed_at IS NULL))
        ORDER BY id FOR UPDATE`;
      if (!weddings.some((wedding) => wedding.current)) return { result: 'not_found' };

      // 5 tentativas por atendente por dia de Brasília (o Admin sem limite).
      const retryAt = await this.dailyLimit({ tx, staff, now });
      if (retryAt) return { result: 'rate_limited', retryAt };

      // Só para donos ativos, nunca para alguém do staff (RN09).
      const owner = await tx.membership.findFirst({
        where: { weddingId, userId, role: 'owner', removedAt: null },
        select: {
          user: {
            select: { email: true, platformRole: true, status: true, accessEmailChangedAt: true },
          },
        },
      });
      if (!owner || owner.user.platformRole !== 'none' || owner.user.status !== 'active')
        return { result: 'not_allowed' };

      // 3 conferências erradas em 24 h travam o casamento (para qualquer papel).
      const failures = await recentFailedChecks({ db: tx, weddingId, now });
      const lockedUntil = failedChecksLockedUntil({ failures });
      if (lockedUntil) return { result: 'locked', availableAt: lockedUntil };

      const { repeat, adminOnly } = await this.adminOnly({
        tx,
        userId,
        changedAt: owner.user.accessEmailChangedAt,
        now,
      });
      if (adminOnly && staff.role !== 'admin') return { result: 'admin_only' };

      // Os 4 dígitos de quem pagou, conferidos aqui; o staff nunca os vê.
      const payers = await tx.payment.findMany({
        where: { weddingId, paidAt: { not: null } },
        select: { payerTaxIdLast4: true },
      });
      if (payers.length > 0) {
        if (!input.payerLast4) return { result: 'checks_required' };
        const typed = normalizeLast4(input.payerLast4);
        if (!payers.some((payer) => payer.payerTaxIdLast4 === typed)) {
          await this.log({
            tx,
            staff,
            weddingId,
            entity: { type: 'user', id: userId },
            action: ACCESS_EMAIL_CHECKS_FAILED_ACTION,
            data: { role: staff.role },
            ipHash: input.ipHash,
            now,
          });
          if (failures.length + 1 >= WEDDING_FAILED_CHECKS_LIMIT)
            await this.openAlert({
              tx,
              type: 'access_email_locked',
              weddingId,
              entityType: 'wedding',
              entityId: weddingId,
              data: { failures: failures.length + 1 },
            });
          return { result: 'checks_failed' };
        }
      }

      if (await this.emailTaken({ tx, email: input.newEmail, userId, now }))
        return { result: 'email_in_use' };

      const oldEmail = activeEmail(owner.user);
      await this.replaceEmail({ tx, userId, newEmail: input.newEmail, now });
      await this.openAlert({
        tx,
        type: 'access_email_changed',
        weddingId,
        entityType: 'user',
        entityId: userId,
        // Só o id: o nome é lido na hora de mostrar (decisão 415(8)).
        data: { byRole: staff.role, repeatWithin7Days: repeat, byUserId: staff.userId },
      });
      await this.log({
        tx,
        staff,
        weddingId,
        entity: { type: 'user', id: userId },
        action: ACCESS_EMAIL_CHANGED_ACTION,
        data: {
          role: staff.role,
          reason: input.reason,
          newEmailMasked: maskEmail(input.newEmail),
          repeatWithin7Days: repeat,
        },
        ipHash: input.ipHash,
        now,
      });
      // Passou pelo vínculo de dona neste casamento: todos os travados são dela.
      await input.onChanged({ weddingIds: weddings.map((wedding) => wedding.id) });
      return { result: 'changed', oldEmail, newEmail: input.newEmail };
    });
  }

  unlock({
    staff,
    weddingId,
    reason,
    ipHash,
    now,
  }: {
    staff: StaffMember;
    weddingId: string;
    reason: string;
    ipHash: string | null;
    now: Date;
  }): Promise<UnlockResult> {
    return this.transaction.run(async (tx): Promise<UnlockResult> => {
      const [wedding] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM weddings
        WHERE id = ${weddingId}::uuid AND status <> 'purged' FOR UPDATE`;
      if (!wedding) return { result: 'not_found' };
      return this.release({ tx, staff, scope: { weddingId }, reason, ipHash, now });
    });
  }

  changeByReferrer(input: ReferrerAccessEmailChangeInput): Promise<AccessEmailChangeResult> {
    const { staff, referrerId, now } = input;
    return this.transaction.run(async (tx): Promise<AccessEmailChangeResult> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`access_email:${staff.userId}`}, 0))`;
      await tx.$queryRaw`SELECT 1 FROM lock_login_email(${input.newEmail}::citext)`;
      const found = await tx.referrer.findUnique({
        where: { id: referrerId },
        select: { userId: true },
      });
      if (!found) return { result: 'not_found' };
      const { userId } = found;
      // Os casamentos em que é pessoa dona, antes das outras linhas.
      const weddings = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM weddings
        WHERE status <> 'purged' AND id IN (
          SELECT wedding_id FROM memberships
          WHERE user_id = ${userId}::uuid AND role = 'owner' AND removed_at IS NULL)
        ORDER BY id FOR UPDATE`;
      // A linha do indicador serializa as conferências dele.
      await tx.$queryRaw`SELECT 1 FROM referrers WHERE id = ${referrerId}::uuid FOR UPDATE`;
      const referrer = await tx.referrer.findUniqueOrThrow({
        where: { id: referrerId },
        select: {
          taxIdType: true,
          taxIdHash: true,
          user: {
            select: { email: true, platformRole: true, status: true, accessEmailChangedAt: true },
          },
        },
      });

      const retryAt = await this.dailyLimit({ tx, staff, now });
      if (retryAt) return { result: 'rate_limited', retryAt };
      const { user } = referrer;
      if (user.platformRole !== 'none' || user.status !== 'active')
        return { result: 'not_allowed' };
      const failures = await recentFailedChecks({ db: tx, referrerId, now });
      const lockedUntil = failedChecksLockedUntil({ failures });
      if (lockedUntil) return { result: 'locked', availableAt: lockedUntil };
      const { repeat, adminOnly } = await this.adminOnly({
        tx,
        userId,
        changedAt: user.accessEmailChangedAt,
        now,
      });
      if (adminOnly && staff.role !== 'admin') return { result: 'admin_only' };

      // Sem documento cadastrado não há o que conferir.
      if (!referrer.taxIdType || !referrer.taxIdHash) return { result: 'checks_required' };
      if (input.taxIdHashOf(referrer.taxIdType) !== referrer.taxIdHash) {
        await this.log({
          tx,
          staff,
          weddingId: null,
          entity: { type: 'referrer', id: referrerId },
          action: ACCESS_EMAIL_CHECKS_FAILED_ACTION,
          data: { role: staff.role },
          ipHash: input.ipHash,
          now,
        });
        if (failures.length + 1 >= WEDDING_FAILED_CHECKS_LIMIT)
          await this.openAlert({
            tx,
            type: 'access_email_locked',
            weddingId: null,
            entityType: 'referrer',
            entityId: referrerId,
            data: { failures: failures.length + 1 },
          });
        return { result: 'checks_failed' };
      }

      if (await this.emailTaken({ tx, email: input.newEmail, userId, now }))
        return { result: 'email_in_use' };
      await this.replaceEmail({ tx, userId, newEmail: input.newEmail, now });
      await this.openAlert({
        tx,
        type: 'access_email_changed',
        weddingId: null,
        entityType: 'user',
        entityId: userId,
        data: { byRole: staff.role, repeatWithin7Days: repeat, byUserId: staff.userId, referrerId },
      });
      await this.log({
        tx,
        staff,
        weddingId: null,
        entity: { type: 'user', id: userId },
        action: ACCESS_EMAIL_CHANGED_ACTION,
        data: {
          role: staff.role,
          reason: input.reason,
          newEmailMasked: maskEmail(input.newEmail),
          repeatWithin7Days: repeat,
          referrerId,
        },
        ipHash: input.ipHash,
        now,
      });
      await input.onChanged({ weddingIds: weddings.map((wedding) => wedding.id) });
      return { result: 'changed', oldEmail: activeEmail(user), newEmail: input.newEmail };
    });
  }

  unlockReferrer({
    staff,
    referrerId,
    reason,
    ipHash,
    now,
  }: Parameters<AccessEmailChanges['unlockReferrer']>[0]): Promise<UnlockResult> {
    return this.transaction.run(async (tx): Promise<UnlockResult> => {
      const [referrer] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM referrers WHERE id = ${referrerId}::uuid FOR UPDATE`;
      if (!referrer) return { result: 'not_found' };
      return this.release({ tx, staff, scope: { referrerId }, reason, ipHash, now });
    });
  }

  private async release({
    tx,
    staff,
    scope,
    reason,
    ipHash,
    now,
  }: {
    tx: Tx;
    staff: StaffMember;
    scope: AccessChangeScope;
    reason: string;
    ipHash: string | null;
    now: Date;
  }): Promise<UnlockResult> {
    const lastUnlock = await lastUnlockAt({ db: tx, scope });
    if (lastUnlock && now.getTime() - lastUnlock.getTime() < UNLOCK_INTERVAL_MS)
      return {
        result: 'too_soon',
        availableAt: new Date(lastUnlock.getTime() + UNLOCK_INTERVAL_MS),
      };
    const failures = await recentFailedChecks({ db: tx, ...scope, now });
    if (failures.length < WEDDING_FAILED_CHECKS_LIMIT) return { result: 'not_locked' };
    const entity =
      'weddingId' in scope
        ? { type: 'wedding', id: scope.weddingId }
        : { type: 'referrer', id: scope.referrerId };
    const weddingId = 'weddingId' in scope ? scope.weddingId : null;
    await this.log({
      tx,
      staff,
      weddingId,
      entity,
      action: ACCESS_EMAIL_UNLOCKED_ACTION,
      data: { reason },
      ipHash,
      now,
    });
    await this.openAlert({
      tx,
      type: 'access_email_unlocked',
      weddingId,
      entityType: entity.type,
      entityId: entity.id,
      data: { byUserId: staff.userId },
    });
    return { result: 'unlocked' };
  }

  /** 5 tentativas por atendente por dia de Brasília (o Admin sem limite). */
  private async dailyLimit({
    tx,
    staff,
    now,
  }: {
    tx: Tx;
    staff: StaffMember;
    now: Date;
  }): Promise<Date | null> {
    if (staff.role !== 'support') return null;
    const day = brasiliaDay({ now });
    const attempts = await tx.applicationLog.count({
      where: {
        actorUserId: staff.userId,
        action: { in: [ACCESS_EMAIL_CHANGED_ACTION, ACCESS_EMAIL_CHECKS_FAILED_ACTION] },
        createdAt: { gte: day.start },
      },
    });
    return attempts >= STAFF_DAILY_ATTEMPTS ? day.next : null;
  }

  /**
   * A 2ª troca em 7 dias, ou o Cancelar de uma troca própria valendo, é só do
   * Admin. A troca dele não derruba o link: usado, desfaz as duas (484(11)).
   */
  private async adminOnly({
    tx,
    userId,
    changedAt,
    now,
  }: {
    tx: Tx;
    userId: string;
    changedAt: Date | null;
    now: Date;
  }): Promise<{ repeat: boolean; adminOnly: boolean }> {
    const open = await tx.emailChange.findFirst({
      where: { userId, canceledAt: null, cancelExpiresAt: { gt: now } },
      select: { id: true },
    });
    const repeat = repeatChangeAdminOnlyUntil({ changedAt, now }) !== null;
    return { repeat, adminOnly: repeat || open !== null };
  }

  /** De outra conta, ou reservado pelo Cancelar da troca de outra pessoa (Conta RN03). */
  private async emailTaken({
    tx,
    email,
    userId,
    now,
  }: {
    tx: Tx;
    email: string;
    userId: string;
    now: Date;
  }): Promise<boolean> {
    const [row] = await tx.$queryRaw<{ taken: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM users WHERE email = ${email}::citext AND id <> ${userId}::uuid)
        OR email_is_reserved(${email}::citext, ${now}::timestamptz, ${userId}::uuid) AS taken`;
    return row.taken;
  }

  /** Grava o e-mail novo; as sessões terminam e o Google antigo deixa de entrar (RN09). */
  private async replaceEmail({
    tx,
    userId,
    newEmail,
    now,
  }: {
    tx: Tx;
    userId: string;
    newEmail: string;
    now: Date;
  }): Promise<void> {
    await tx.user.update({
      where: { id: userId },
      data: { email: newEmail, accessEmailChangedAt: now },
    });
    await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
    await tx.authIdentity.deleteMany({ where: { userId } });
  }

  private async log({
    tx,
    staff,
    weddingId,
    entity,
    action,
    data,
    ipHash,
    now,
  }: {
    tx: Tx;
    staff: StaffMember;
    weddingId: string | null;
    entity: { type: string; id: string };
    action: string;
    data: Record<string, unknown>;
    ipHash: string | null;
    now: Date;
  }): Promise<void> {
    await tx.applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action,
        actorKind: 'admin',
        actorUserId: staff.userId,
        weddingId,
        entityType: entity.type,
        entityId: entity.id,
        data: data as Prisma.InputJsonValue,
        ipHash,
      },
    });
  }

  /**
   * O alerta aberto do mesmo tipo e entidade recebe o dado novo (a 2ª troca em
   * 7 dias pelo Admin, a nova liberação): um alerta só, com o retrato atual.
   */
  private async openAlert({
    tx,
    type,
    weddingId,
    entityType,
    entityId,
    data,
  }: {
    tx: Tx;
    type: 'access_email_changed' | 'access_email_locked' | 'access_email_unlocked';
    weddingId: string | null;
    entityType: string;
    entityId: string;
    data: Record<string, unknown>;
  }): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO alerts (id, type, wedding_id, entity_type, entity_id, data)
      VALUES (${uuidV7()}::uuid, ${type}::alert_type, ${weddingId}::uuid, ${entityType},
              ${entityId}, ${JSON.stringify(data)}::jsonb)
      ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open'
      DO UPDATE SET data = EXCLUDED.data`;
  }
}
