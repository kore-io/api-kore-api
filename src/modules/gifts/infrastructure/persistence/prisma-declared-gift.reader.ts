import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  DeclaredGiftDetails,
  DeclaredGiftReader,
} from '@/modules/gifts/application/ports/declared-gift-reader.port';

type Signed = {
  id: string;
  amountCents: number;
  message: string | null;
  signedByGuestId: string | null;
};

const view = ({ weddingId, hidden }: { weddingId: string; hidden: boolean }) => ({
  weddingId,
  withdrawnAt: null,
  hiddenAt: hidden ? { not: null } : null,
});

/**
 * Na transação do vínculo, com a RLS; no Ver como o casal, no papel
 * kore_support, que não lê o valor, a mensagem nem quem assinou (decisão 385):
 * por isso cada consulta escolhe as colunas.
 */
@Injectable()
export class PrismaDeclaredGiftReader implements DeclaredGiftReader {
  constructor(private readonly tenant: TenantTransaction) {}

  async list({
    weddingId,
    hidden,
    giftId,
    after,
    limit,
    details,
  }: Parameters<DeclaredGiftReader['list']>[0]) {
    const tx = this.tenant.client();
    const rows = await tx.declaredGift.findMany({
      where: {
        ...view({ weddingId, hidden }),
        ...(giftId ? { giftId } : {}),
        ...(after
          ? {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(limit === null ? {} : { take: limit }),
      select: { id: true, giftId: true, giftTitle: true, partyId: true, createdAt: true },
    });
    const parties = await tx.party.findMany({
      where: { weddingId, id: { in: rows.flatMap((row) => row.partyId ?? []) } },
      select: { id: true, name: true },
    });
    const partyNames = new Map(parties.map((party) => [party.id, party.name]));
    const detailsOf = await this.details({
      weddingId,
      ids: rows.map((row) => row.id),
      access: details,
    });
    // O aviso apagado entre as duas leituras (o pedido do titular) sai da
    // resposta: quem lê os detalhes nunca recebe uma linha sem eles.
    const complete = details === 'none' ? rows : rows.filter((row) => detailsOf.has(row.id));
    return complete.map(({ partyId, ...row }) => ({
      ...row,
      partyName: (partyId && partyNames.get(partyId)) || null,
      details: detailsOf.get(row.id) ?? null,
    }));
  }

  private async details({
    weddingId,
    ids,
    access,
  }: {
    weddingId: string;
    ids: string[];
    access: Parameters<DeclaredGiftReader['list']>[0]['details'];
  }): Promise<Map<string, DeclaredGiftDetails>> {
    if (access === 'none' || ids.length === 0) return new Map();
    const tx = this.tenant.client();
    const signed: Signed[] =
      access === 'member'
        ? await tx.declaredGift.findMany({
            where: { weddingId, id: { in: ids } },
            select: { id: true, amountCents: true, message: true, signedByGuestId: true },
          })
        : await tx.$queryRaw<Signed[]>`
            SELECT id, amount_cents AS "amountCents", message,
                   signed_by_guest_id AS "signedByGuestId"
            FROM support_declared_gift_details(ARRAY[${Prisma.join(ids)}]::uuid[])`;
    const guests = await tx.guest.findMany({
      where: { weddingId, id: { in: signed.flatMap((row) => row.signedByGuestId ?? []) } },
      select: { id: true, name: true },
    });
    const names = new Map(guests.map((guest) => [guest.id, guest.name]));
    return new Map(
      signed.map(({ id, signedByGuestId, amountCents, message }) => [
        id,
        {
          signerName: (signedByGuestId && names.get(signedByGuestId)) || null,
          amountCents,
          message,
        },
      ]),
    );
  }

  async giftOptions({ weddingId, hidden }: { weddingId: string; hidden: boolean }) {
    const rows = await this.tenant.client().declaredGift.findMany({
      where: { ...view({ weddingId, hidden }), giftId: { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['giftId'],
      select: { giftId: true, giftTitle: true },
    });
    return rows
      .map((row) => ({ giftId: row.giftId!, title: row.giftTitle }))
      .sort((a, b) => a.title.localeCompare(b.title, 'pt-BR') || a.giftId.localeCompare(b.giftId));
  }

  async supportSessionIsAdmin(): Promise<boolean> {
    const [{ admin }] = await this.tenant.client().$queryRaw<[{ admin: boolean }]>`
      SELECT support_session_is_admin() AS admin`;
    return admin;
  }

  wedding({ weddingId }: { weddingId: string }) {
    return this.tenant.client().wedding.findFirst({
      where: { id: weddingId },
      select: { slug: true, timezone: true },
    });
  }

  async hidden({ weddingId, declarationId }: { weddingId: string; declarationId: string }) {
    const row = await this.tenant.client().declaredGift.findFirst({
      where: { weddingId, id: declarationId, withdrawnAt: null },
      select: { hiddenAt: true },
    });
    return row && row.hiddenAt !== null;
  }

  async setHidden({
    weddingId,
    declarationId,
    hiddenByUserId,
    hiddenAt,
    now,
  }: Parameters<DeclaredGiftReader['setHidden']>[0]) {
    // SQL direto: o app só atualiza as colunas da ocultação e o updated_at. Só
    // muda quem está no estado oposto: dois pedidos iguais ao mesmo tempo fazem
    // uma mudança só (e um registro no log).
    const changed = await this.tenant.client().$executeRaw`
      UPDATE declared_gifts
      SET hidden_at = ${hiddenAt}::timestamptz, hidden_by_user_id = ${hiddenByUserId}::uuid,
          updated_at = ${now}::timestamptz
      WHERE wedding_id = ${weddingId}::uuid AND id = ${declarationId}::uuid
        AND withdrawn_at IS NULL
        AND (hidden_at IS NULL) = ${hiddenAt !== null}::boolean`;
    return changed === 1;
  }
}
