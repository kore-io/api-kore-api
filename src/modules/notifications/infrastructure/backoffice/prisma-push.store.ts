import { Injectable } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { commissionNoticeOf } from '@/modules/notifications/application/commission-notice';
import type {
  PushStore,
  PushType,
  StoredPushSubscription,
} from '@/modules/notifications/application/ports/push-store.port';
import { partnerNamesOf, preferenceWhere, recipientRole } from './notification-recipient';

/** Pela conexão do backoffice (sem RLS): o worker atravessa as pessoas. */
@Injectable()
export class PrismaPushStore implements PushStore {
  constructor(private readonly prisma: BackofficePrismaService) {}

  async recipient({
    userId,
    weddingId,
    type,
    groupKey,
    now,
  }: {
    userId: string;
    weddingId: string;
    type: PushType;
    groupKey?: string;
    now: Date;
  }): ReturnType<PushStore['recipient']> {
    // A comissão é da pessoa indicadora, com ou sem vínculo no casamento
    // (Comissões do indicador RN09), e segue a preferência geral.
    const found =
      type === 'commission'
        ? (await this.prisma.referrer.findUnique({ where: { userId }, select: { id: true } }))
          ? ('planner' as const)
          : null
        : await recipientRole({ db: this.prisma, userId, weddingId });
    // A cobrança e os presentes informados são só das pessoas donas (Publicar e
    // pagar RN13; Presentes informados RN10).
    const role = (type === 'billing' || type === 'gift') && found !== 'owner' ? null : found;
    const [preference, subscriptions, notification, blocked] = await Promise.all([
      role
        ? this.prisma.notificationPreference.findFirst({
            where: preferenceWhere({ role, userId, weddingId, type }),
            select: { push: true },
          })
        : null,
      this.prisma.pushSubscription.findMany({
        where: { userId },
        select: {
          id: true,
          endpoint: true,
          p256dh: true,
          auth: true,
          session: { select: { revokedAt: true, expiresAt: true } },
        },
      }),
      this.prisma.notification.findFirst({
        where: { userId, weddingId, type, readAt: null, ...(groupKey ? { groupKey } : {}) },
        orderBy: { updatedAt: 'desc' },
        select: { groupKey: true, count: true, payload: true },
      }),
      this.prisma.wedding.count({ where: { id: weddingId, blockedAt: { not: null } } }),
    ]);
    const first = Array.isArray(notification?.payload)
      ? (notification.payload as { name?: string; partnerNames?: [string, string] }[])[0]
      : undefined;
    return {
      member: role !== null,
      weddingBlocked: blocked > 0,
      role,
      partnerNames:
        type === 'commission'
          ? (first?.partnerNames ?? ['', ''])
          : role === 'planner'
            ? await partnerNamesOf({ db: this.prisma, weddingId })
            : ['', ''],
      push: preference?.push ?? false,
      subscriptions: subscriptions.map(({ session, ...subscription }): StoredPushSubscription => ({
        ...subscription,
        sessionActive: session.revokedAt === null && session.expiresAt > now,
      })),
      notification: notification
        ? {
            groupKey: notification.groupKey,
            count: notification.count,
            firstGroupName: first?.name ?? null,
            ...(type === 'commission'
              ? { commission: commissionNoticeOf({ payload: notification.payload }) }
              : {}),
          }
        : null,
    };
  }

  async remove({ ids }: { ids: readonly string[] }): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.pushSubscription.deleteMany({ where: { id: { in: [...ids] } } });
  }

  async markSuccess({ ids, now }: { ids: readonly string[]; now: Date }): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.pushSubscription.updateMany({
      where: { id: { in: [...ids] } },
      data: { lastSuccessAt: now },
    });
  }
}
