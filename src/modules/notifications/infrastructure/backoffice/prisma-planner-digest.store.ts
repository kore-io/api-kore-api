import { Injectable } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type {
  LockedPlannerDigest,
  PlannerDigestChange,
  PlannerDigestStore,
  PlannerDigestWedding,
} from '@/modules/notifications/application/ports/planner-digest-store.port';
import { partnerNamesOf, recipientRole } from './notification-recipient';
import { activeEmail } from '@/shared/kernel/account/active-email';

/** O envio cabe na transação (o SMTP aceita em segundos). */
const SEND_TRANSACTION_TIMEOUT_MS = 30_000;

/** Pela conexão do backoffice (sem RLS): a conferência do vínculo é explícita (D18). */
@Injectable()
export class PrismaPlannerDigestStore implements PlannerDigestStore {
  constructor(private readonly prisma: BackofficePrismaService) {}

  /**
   * Só quem ainda pode receber: a resposta com a colaboração ativa, a
   * publicação com a colaboração ou a indicação, e a preferência geral do tipo
   * em Resumo diário (o padrão). Sem isso, a lista só cresceria. O envio
   * confere tudo de novo, travado (D18).
   */
  async candidates(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>`
      SELECT DISTINCT n.user_id::text AS user_id
      FROM notifications n
      JOIN users du ON du.id = n.user_id AND du.status <> 'deleted'
      JOIN referrers r ON r.user_id = n.user_id AND r.kind = 'planner' AND r.status = 'active'
      JOIN planners p ON p.referrer_id = r.id
      LEFT JOIN notification_email_states s
        ON s.user_id = n.user_id AND s.wedding_id = n.wedding_id
      WHERE n.type IN ('rsvp', 'wedding_published')
        AND NOT EXISTS (
          SELECT 1 FROM weddings wb WHERE wb.id = n.wedding_id AND wb.blocked_at IS NOT NULL)
        AND (
          CASE WHEN n.type = 'wedding_published' THEN s.published_emailed_through
          ELSE s.emailed_through END IS NULL
          OR n.updated_at > CASE WHEN n.type = 'wedding_published'
            THEN s.published_emailed_through ELSE s.emailed_through END)
        AND COALESCE((
          SELECT np.email::text FROM notification_preferences np
          WHERE np.user_id = n.user_id AND np.wedding_id IS NULL AND np.type = n.type
        ), 'daily') = 'daily'
        AND (
          EXISTS (
            SELECT 1 FROM memberships m
            WHERE m.user_id = n.user_id AND m.wedding_id = n.wedding_id
              AND m.role = 'collaborator' AND m.removed_at IS NULL)
          OR (n.type = 'wedding_published' AND EXISTS (
            SELECT 1 FROM weddings w WHERE w.id = n.wedding_id AND w.referrer_id = r.id)))
        AND NOT EXISTS (
          SELECT 1 FROM memberships m
          WHERE m.user_id = n.user_id AND m.wedding_id = n.wedding_id
            AND m.role = 'owner' AND m.removed_at IS NULL)`;
    return rows.map((row) => row.user_id);
  }

  async withLockedDigest({
    userId,
    work,
  }: {
    userId: string;
    work: (state: LockedPlannerDigest) => Promise<PlannerDigestChange | null>;
  }): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          INSERT INTO notification_digest_states (user_id, updated_at)
          VALUES (${userId}::uuid, now())
          ON CONFLICT (user_id) DO NOTHING`;
        const [state] = await tx.$queryRaw<{ last_digest_date: string | null }[]>`
          SELECT to_char(last_digest_date, 'YYYY-MM-DD') AS last_digest_date
          FROM notification_digest_states WHERE user_id = ${userId}::uuid FOR UPDATE`;
        const user = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: { email: true, name: true, status: true, emailIssue: true },
        });
        // A conta excluída não recebe e-mail, nem esperando a lápide (Conta RN10).
        if (user.status === 'deleted') return;
        // O e-mail devolveu ou reclamou (decisão 509(4)): o cursor não anda, e o envio
        // retoma quando a marca sai.
        if (user.emailIssue) return;
        const preferences = await tx.notificationPreference.findMany({
          where: { userId, weddingId: null, type: { in: ['rsvp', 'wedding_published'] } },
          select: { type: true, email: true },
        });
        const notifications = await tx.notification.findMany({
          where: { userId, type: { in: ['rsvp', 'wedding_published'] } },
          select: { weddingId: true, type: true, payload: true, updatedAt: true },
        });
        const states = await tx.notificationEmailState.findMany({
          where: { userId, weddingId: { in: [...new Set(notifications.map((n) => n.weddingId))] } },
          select: { weddingId: true, emailedThrough: true, publishedEmailedThrough: true },
        });
        const weddings: PlannerDigestWedding[] = [];
        for (const weddingId of new Set(notifications.map((n) => n.weddingId))) {
          const state = states.find((row) => row.weddingId === weddingId);
          const emailedThrough = state?.emailedThrough ?? null;
          // Um cursor por tipo (decisão 308(5)): o das respostas anda também
          // pelo e-mail na hora; o da publicação, só pelo Resumo.
          const cursorOf = (type: string) =>
            type === 'wedding_published'
              ? (state?.publishedEmailedThrough ?? null)
              : emailedThrough;
          const fresh = notifications.filter((n) => {
            if (n.weddingId !== weddingId) return false;
            const cursor = cursorOf(n.type);
            return !cursor || n.updatedAt > cursor;
          });
          if (fresh.length === 0) continue;
          // Casamento bloqueado RN06: o casamento fica fora do Resumo e o cursor
          // dele não anda; retoma no desbloqueio.
          if ((await tx.wedding.count({ where: { id: weddingId, blockedAt: { not: null } } })) > 0)
            continue;
          // D18: na hora de mandar, a colaboração ativa (respostas e publicação)
          // ou a indicação (só a publicação). O casamento de que é dona fica de fora.
          const role = await recipientRole({ db: tx, userId, weddingId });
          if (role === 'owner') continue;
          const referrer =
            role === 'planner'
              ? false
              : (await tx.wedding.count({
                  where: {
                    id: weddingId,
                    referrer: { userId, kind: 'planner', status: 'active' },
                  },
                })) > 0;
          const published = fresh.find((n) => n.type === 'wedding_published');
          weddings.push({
            weddingId,
            partnerNames: await partnerNamesOf({ db: tx, weddingId }),
            emailedThrough,
            rsvpPayloads:
              role === 'planner'
                ? fresh.filter((n) => n.type === 'rsvp').map((n) => n.payload)
                : [],
            publishedAt: published && (role === 'planner' || referrer) ? published.updatedAt : null,
          });
        }
        const frequency = (type: string) =>
          preferences.find((preference) => preference.type === type)?.email ?? 'daily';
        const change = await work({
          email: activeEmail(user),
          firstName: user.name?.trim().split(/\s+/)[0] || null,
          lastDigestDate: state.last_digest_date,
          rsvpFrequency: frequency('rsvp'),
          publishedFrequency: frequency('wedding_published'),
          weddings,
        });
        if (!change) return;
        await tx.notificationDigestState.update({
          where: { userId },
          data: { lastDigestDate: new Date(`${change.lastDigestDate}T00:00:00Z`) },
        });
        for (const { weddingId, emailedThrough, publishedEmailedThrough } of change.cursors) {
          const data = {
            ...(emailedThrough ? { emailedThrough } : {}),
            ...(publishedEmailedThrough ? { publishedEmailedThrough } : {}),
          };
          await tx.notificationEmailState.upsert({
            where: { userId_weddingId: { userId, weddingId } },
            create: { userId, weddingId, ...data },
            update: data,
          });
        }
      },
      { timeout: SEND_TRANSACTION_TIMEOUT_MS },
    );
  }
}
