import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  crossedPayoutMinimum,
  firstReleasedParts,
} from '@/modules/billing/domain/payouts/commission-notices';
import type {
  CommissionRelease,
  ReleasedCommission,
} from '@/modules/billing/application/ports/commission-release.port';

/** O mesmo da função do pedido, sem linha de Configurações. */
const DEFAULT_PAYOUT_MIN_CENTS = 5000;

interface ReleasedPart extends ReleasedCommission {
  paymentId: string;
  referrerId: string;
  installmentNumber: number;
  installmentCount: number;
}

const firstName = (value: string | null | undefined): string =>
  (value ?? '').trim().split(/\s+/)[0] ?? '';

/** Pela conexão do backoffice (sem RLS): a rotina atravessa os indicadores. */
@Injectable()
export class PrismaCommissionRelease implements CommissionRelease {
  constructor(private readonly prisma: BackofficePrismaService) {}

  release({
    now,
    referrerId,
  }: {
    now: Date;
    referrerId?: string;
  }): ReturnType<CommissionRelease['release']> {
    const only = referrerId ? Prisma.sql`AND c.referrer_id = ${referrerId}::uuid` : Prisma.empty;
    return this.prisma.$transaction(async (tx) => {
      // A ordem única das travas (G2): o Wedding, que a notificação referencia, e o Referrer antes
      // das comissões. Um estorno e um pedido de repasse travam várias partes do mesmo pagamento;
      // sem isto, cruzavam com a rodada. O saldo lido abaixo também fica parado.
      const open = Prisma.sql`
        SELECT 1 FROM commissions c
        WHERE c.status = 'pending' ${only}
          AND (c.received_at IS NULL OR (c.available_at AT TIME ZONE 'America/Sao_Paulo')::date
               <= (${now}::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date)`;
      await tx.$queryRaw`
        SELECT w.id FROM weddings w WHERE EXISTS (${open} AND c.wedding_id = w.id)
        ORDER BY w.id FOR KEY SHARE OF w`;
      await tx.$queryRaw`
        SELECT r.id FROM referrers r WHERE EXISTS (${open} AND c.referrer_id = r.id)
        ORDER BY r.id FOR UPDATE OF r`;
      // A comissão sem a entrada (a versão anterior grava assim, se o servidor voltar a ela)
      // a toma do pagamento: a parte de 1 de 1 espera a última parcela. Sem parcela recebida,
      // continua a aguardar, e não segura as outras.
      await tx.$executeRaw`
        UPDATE commissions c
        SET received_at = i.received_at,
            available_at = CASE WHEN c.hold_until IS NULL THEN c.available_at
                                ELSE GREATEST(c.hold_until, i.received_at) END,
            updated_at = ${now}
        FROM payments p, payment_installments i
        WHERE c.received_at IS NULL AND p.id = c.payment_id AND i.payment_id = p.id
          AND i.installment_number = p.installments - c.installment_count + c.installment_number
          AND i.received_at IS NOT NULL
          ${only}`;
      // Idempotente: só o que ainda está pending muda; a notificação, só dessas.
      const released = await tx.$queryRaw<ReleasedPart[]>`
        UPDATE commissions c
        SET status = 'available', updated_at = ${now}
        FROM referrers r
        WHERE r.id = c.referrer_id AND c.status = 'pending' AND c.received_at IS NOT NULL
          AND (c.available_at AT TIME ZONE 'America/Sao_Paulo')::date
              <= (${now}::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date
          ${only}
        RETURNING c.id::text AS id, r.user_id::text AS "referrerUserId",
                  c.wedding_id::text AS "weddingId", c.amount_cents AS "amountCents",
                  c.payment_id::text AS "paymentId", c.referrer_id::text AS "referrerId",
                  c.installment_number AS "installmentNumber",
                  c.installment_count AS "installmentCount"`;
      if (released.length === 0) return { released, notices: [] };
      // A conta excluída não recebe notificação nova (Conta RN10, 475 A11): o dinheiro segue
      // para o repasse de encerramento, e a lápide não guarda o nome do casal de quem saiu.
      const deletedUsers = new Set(
        (
          await tx.user.findMany({
            where: {
              id: { in: [...new Set(released.map((row) => row.referrerUserId))] },
              status: 'deleted',
            },
            select: { id: true },
          })
        ).map((user) => user.id),
      );
      const notifiable = released.filter((row) => !deletedUsers.has(row.referrerUserId));
      if (notifiable.length === 0) return { released, notices: [] };
      const before = await tx.commission.findMany({
        where: {
          paymentId: { in: [...new Set(notifiable.map((row) => row.paymentId))] },
          id: { notIn: released.map((row) => row.id) },
          status: { in: ['available', 'paid'] },
        },
        distinct: ['paymentId'],
        select: { paymentId: true },
      });
      const firsts = firstReleasedParts({
        released: notifiable,
        alreadyReleasedPaymentIds: new Set(before.map((row) => row.paymentId)),
      });
      const crossed = await this.crossedMinimum({ tx, released: notifiable });
      const partners = await tx.partner.findMany({
        where: { weddingId: { in: [...new Set(notifiable.map((row) => row.weddingId))] } },
        select: { weddingId: true, slot: true, displayName: true },
      });
      const namesOf = (weddingId: string): [string, string] => {
        const name = (slot: number) =>
          firstName(
            partners.find((p) => p.weddingId === weddingId && p.slot === slot)?.displayName,
          );
        return [name(1), name(2)];
      };
      // "R$ 67,42 de comissão de Ana e Marcos disponível para repasse" (RN09): o
      // app monta o texto; os nomes vão no payload (a lápide não os apaga daqui).
      const rows = [
        ...firsts.map((row) => ({
          userId: row.referrerUserId,
          weddingId: row.weddingId,
          groupKey: `commission:${row.id}`,
          payload: {
            commissionId: row.id,
            amountCents: row.amountCents,
            partnerNames: namesOf(row.weddingId),
            total: row.installmentCount,
            at: now.toISOString(),
          },
        })),
        // O aviso do saldo não é de um casamento; a linha guarda o da parte que o completou.
        ...crossed.map(({ part, balanceCents }) => ({
          userId: part.referrerUserId,
          weddingId: part.weddingId,
          groupKey: `commission-minimum:${part.id}`,
          payload: {
            kind: 'payout_minimum',
            amountCents: balanceCents,
            at: now.toISOString(),
          },
        })),
      ];
      await tx.notification.createMany({
        data: rows.map(({ payload, ...row }, index) => ({
          ...row,
          id: uuidV7({ now: now.getTime() + index }),
          type: 'commission' as const,
          payload: [payload] as Prisma.InputJsonValue,
          createdAt: now,
          updatedAt: now,
        })),
        skipDuplicates: true,
      });
      return {
        released,
        notices: rows.map(({ userId, weddingId, groupKey }) => ({ userId, weddingId, groupKey })),
      };
    });
  }

  /** Quem passou do mínimo nesta rodada, com a última parte liberada e o saldo de agora. */
  private async crossedMinimum({
    tx,
    released,
  }: {
    tx: Prisma.TransactionClient;
    released: readonly ReleasedPart[];
  }): Promise<{ part: ReleasedPart; balanceCents: number }[]> {
    const referrerIds = [...new Set(released.map((row) => row.referrerId))];
    const [settings, commissions, adjustments] = [
      await tx.referralSettings.findFirst({
        orderBy: { createdAt: 'desc' },
        select: { payoutMinCents: true },
      }),
      await tx.commission.groupBy({
        by: ['referrerId'],
        where: { referrerId: { in: referrerIds }, status: 'available', payoutId: null },
        _sum: { amountCents: true },
      }),
      await tx.commissionAdjustment.groupBy({
        by: ['referrerId'],
        where: { referrerId: { in: referrerIds }, payoutId: null },
        _sum: { amountCents: true },
      }),
    ];
    const sumOf = (
      rows: { referrerId: string; _sum: { amountCents: number | null } }[],
      referrerId: string,
    ) => rows.find((row) => row.referrerId === referrerId)?._sum.amountCents ?? 0;
    return referrerIds.flatMap((referrerId) => {
      const parts = released.filter((row) => row.referrerId === referrerId);
      // O mesmo saldo do pedido de repasse (Repasse RN04): os ajustes contam.
      const balanceCents = sumOf(commissions, referrerId) + sumOf(adjustments, referrerId);
      return crossedPayoutMinimum({
        balanceCents,
        releasedCents: parts.reduce((total, part) => total + part.amountCents, 0),
        minimumCents: settings?.payoutMinCents ?? DEFAULT_PAYOUT_MIN_CENTS,
      })
        ? [{ part: parts[parts.length - 1], balanceCents }]
        : [];
    });
  }
}
