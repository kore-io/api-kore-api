import type { Prisma } from '@/generated/prisma/client';
import type { RequestedBy } from '@/modules/gifts/application/ports/pix-key-store.port';
import type { PixKeyRecord } from '@/modules/gifts/domain/pix-key-view';

/** As linhas da chave do casamento, pela conexão recebida: sem o cifrado e os hashes (RN16). */
export async function pixKeyRows({
  client,
  weddingId,
}: {
  client: Pick<Prisma.TransactionClient, 'pixKey'>;
  weddingId: string;
}): Promise<(PixKeyRecord & RequestedBy)[]> {
  // Só as colunas do GRANT do app.
  const rows = await client.pixKey.findMany({
    where: { weddingId },
    select: {
      id: true,
      createdAt: true,
      keyType: true,
      kind: true,
      keyMasked: true,
      holderName: true,
      city: true,
      status: true,
      requestedByUserId: true,
      confirmExpiresAt: true,
      activeFrom: true,
      canceledAt: true,
      cancelReason: true,
      activationCause: true,
      requestedBy: { select: { name: true, email: true } },
    },
  });
  return rows.map(({ requestedBy, ...row }) => ({
    ...row,
    requestedByName: requestedBy?.name ?? null,
    requestedByEmail: requestedBy?.email ?? null,
  }));
}
