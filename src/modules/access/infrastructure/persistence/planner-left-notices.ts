import type { Prisma } from '@/generated/prisma/client';
import type { PlannerLeftNotice } from '@/modules/access/application/ports/collaboration-notice-mailer.port';
import { firstName } from '@/modules/access/domain/invitations/access-invitation';
import { creditNameForSite } from '@/modules/access/domain/profiles/planner-profile';

/**
 * Os avisos "a cerimonialista saiu", um por pessoa dona (Notificações da
 * cerimonialista RN09; D19), pela conexão recebida: a da requisição, quando ela
 * sai por conta própria, ou a do backoffice, quando a conta dela é excluída (Conta
 * RN10). Vazio quando quem sai não tem Planner ativo (o vendedor). Lido antes da
 * remoção: depois, a RLS já não mostra o casamento e o Referrer já não está ativo.
 */
export async function plannerLeftNoticesOf({
  client: tx,
  weddingId,
  userId,
}: {
  client: Pick<Prisma.TransactionClient, 'user' | 'partner' | 'membership'>;
  weddingId: string;
  userId: string;
}): Promise<PlannerLeftNotice[]> {
  const planner = await tx.user.findUnique({
    where: { id: userId },
    select: {
      name: true,
      referrer: {
        select: { kind: true, status: true, planner: { select: { creditName: true } } },
      },
    },
  });
  const referrer = planner?.referrer;
  if (referrer?.kind !== 'planner' || referrer.status !== 'active' || !referrer.planner) return [];
  const partners = await tx.partner.findMany({
    where: { weddingId },
    orderBy: { slot: 'asc' },
    select: { displayName: true, userId: true },
  });
  const owners = await tx.membership.findMany({
    where: { weddingId, role: 'owner', removedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { userId: true, user: { select: { email: true, name: true } } },
  });
  const partnerNames: [string, string] = [
    firstName({ name: partners[0]?.displayName ?? '' }),
    firstName({ name: partners[1]?.displayName ?? '' }),
  ];
  const plannerName = (planner?.name ?? '').trim();
  // O nome da assessoria como o site e o convite mostram (Assinatura RN03); o
  // que não passa no predicado cai no nome dela.
  const agencyName = creditNameForSite({ raw: referrer.planner.creditName }) ?? plannerName;
  return owners
    .flatMap((owner) => (owner.user.email ? [{ ...owner, to: owner.user.email }] : []))
    .map((owner) => ({
      to: owner.to,
      ownerName: firstName({
        name:
          partners.find((partner) => partner.userId === owner.userId)?.displayName ??
          owner.user.name ??
          '',
      }),
      plannerName,
      agencyName,
      partnerNames,
    }));
}
