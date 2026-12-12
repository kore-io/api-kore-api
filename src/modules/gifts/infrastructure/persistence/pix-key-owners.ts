import type { Prisma } from '@/generated/prisma/client';
import type { PixKeyOwner } from '@/modules/gifts/application/ports/pix-key-store.port';

const firstWord = (name: string | null): string | null => name?.trim().split(/\s+/)[0] || null;

/** As pessoas donas ativas, com o vínculo aceito (RN14), pela conexão recebida. */
export async function pixKeyOwners({
  client,
  weddingId,
}: {
  client: Pick<Prisma.TransactionClient, 'membership' | 'partner'>;
  weddingId: string;
}): Promise<PixKeyOwner[]> {
  const members = await client.membership.findMany({
    where: { weddingId, role: 'owner', removedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { userId: true, user: { select: { email: true, name: true } } },
  });
  const partners = await client.partner.findMany({
    where: { weddingId },
    orderBy: { slot: 'asc' },
    select: { userId: true, displayName: true },
  });
  return members.flatMap(({ userId, user }) => {
    // Quem foi excluído já saiu do casamento; o e-mail nulo é só da lápide.
    if (user.email === null) return [];
    const firstName = firstWord(user.name);
    const partner = partners.find((item) => item.userId === userId) ?? partners[0];
    return [
      {
        userId,
        email: user.email,
        firstName,
        displayName: firstName ?? firstWord(partner?.displayName ?? null) ?? user.email,
      },
    ];
  });
}
