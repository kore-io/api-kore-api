import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  GiftData,
  GiftRow,
  GiftStore,
  TrashedGift,
} from '@/modules/gifts/application/ports/gift-store.port';

const SELECT = {
  id: true,
  kind: true,
  title: true,
  description: true,
  imageId: true,
  amountCents: true,
  suggestedAmountsCents: true,
  position: true,
  closedAt: true,
} satisfies Prisma.GiftSelect;

/** As colunas do tipo: a lista de sugestões é nula no item (chk_gifts_fund). */
const columns = ({ suggestedAmountsCents, ...data }: GiftData) => ({
  ...data,
  // O Prisma não grava NULL numa lista: a coluna fica de fora na criação do item.
  suggestedAmountsCents: suggestedAmountsCents ?? undefined,
});

@Injectable()
export class PrismaGiftStore implements GiftStore {
  constructor(private readonly tenant: TenantTransaction) {}

  list({ weddingId }: { weddingId: string }): Promise<GiftRow[]> {
    return this.rows({ weddingId, deletedAt: null });
  }

  async find({ weddingId, giftId }: { weddingId: string; giftId: string }) {
    const [row] = await this.rows({ weddingId, id: giftId, deletedAt: null });
    return row ?? null;
  }

  async lastPosition({ weddingId }: { weddingId: string }): Promise<number> {
    const { _max } = await this.tenant
      .client()
      .gift.aggregate({ where: { weddingId }, _max: { position: true } });
    return _max.position ?? 0;
  }

  async create({
    id,
    weddingId,
    position,
    data,
    now,
  }: Parameters<GiftStore['create']>[0]): Promise<void> {
    await this.tenant.client().gift.createMany({
      data: [{ id, weddingId, position, createdAt: now, updatedAt: now, ...columns(data) }],
    });
  }

  async update({ weddingId, giftId, data, now }: Parameters<GiftStore['update']>[0]) {
    // Num comando só: o tipo, o valor e as sugestões mudam juntos (chk_gifts_item
    // e chk_gifts_fund), e o Prisma não grava NULL numa lista.
    await this.tenant.client().$executeRaw`
      UPDATE gifts
      SET kind = ${data.kind}::gift_kind, title = ${data.title},
          description = ${data.description}, image_id = ${data.imageId}::uuid,
          amount_cents = ${data.amountCents}::int,
          suggested_amounts_cents = ${data.suggestedAmountsCents}::int[],
          updated_at = ${now}::timestamptz
      WHERE wedding_id = ${weddingId}::uuid AND id = ${giftId}::uuid`;
  }

  async setClosed({ weddingId, giftId, closedAt, now }: Parameters<GiftStore['setClosed']>[0]) {
    await this.tenant.client().gift.updateMany({
      where: { weddingId, id: giftId },
      data: { closedAt, updatedAt: now },
    });
  }

  async setDeleted({ weddingId, giftId, deletedAt, now }: Parameters<GiftStore['setDeleted']>[0]) {
    await this.tenant.client().gift.updateMany({
      where: { weddingId, id: giftId },
      data: { deletedAt, updatedAt: now },
    });
  }

  async listTrashed({ weddingId }: { weddingId: string }): Promise<TrashedGift[]> {
    const rows = await this.tenant.client().gift.findMany({
      where: { weddingId, deletedAt: { not: null } },
      orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, title: true, closedAt: true, deletedAt: true },
    });
    return rows.map((row) => ({ ...row, deletedAt: row.deletedAt as Date }));
  }

  countListed({ weddingId }: { weddingId: string }): Promise<number> {
    return this.tenant.client().gift.count({ where: { weddingId, deletedAt: null } });
  }

  async setPosition({ weddingId, giftId, position, now }: Parameters<GiftStore['setPosition']>[0]) {
    await this.tenant.client().gift.updateMany({
      where: { weddingId, id: giftId },
      data: { position, updatedAt: now },
    });
  }

  private async rows(where: Prisma.GiftWhereInput): Promise<GiftRow[]> {
    const tx = this.tenant.client();
    const gifts = await tx.gift.findMany({
      where,
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      select: SELECT,
    });
    if (gifts.length === 0) return [];
    // Os desfeitos não contam; os ocultos, sim (RN07). O filtro vai pelo id do
    // presente, sem as colunas que o suporte não lê (decisão 385).
    const declared = await tx.declaredGift.findMany({
      where: { giftId: { in: gifts.map((gift) => gift.id) }, withdrawnAt: null },
      distinct: ['giftId'],
      select: { giftId: true },
    });
    const withDeclarations = new Set(declared.map((row) => row.giftId));
    return gifts.map(({ suggestedAmountsCents, ...gift }) => ({
      ...gift,
      // No item, o Prisma lê a coluna nula como lista vazia.
      suggestedAmountsCents: gift.kind === 'fund' ? suggestedAmountsCents : null,
      hasDeclarations: withDeclarations.has(gift.id),
    }));
  }
}
