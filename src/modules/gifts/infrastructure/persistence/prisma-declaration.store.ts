import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type {
  DeclarationStore,
  PartyDeclaration,
  PartySigner,
} from '@/modules/gifts/application/ports/declaration-store.port';

/** As colunas que o papel do grupo lê (sem a ocultação, RN07). */
const SELECT = {
  id: true,
  giftId: true,
  giftTitle: true,
  signedByGuestId: true,
  amountCents: true,
  message: true,
  createdAt: true,
} as const;

/**
 * Na transação corrente, sempre pela RLS: as policies *_party_* limitam ao
 * grupo do cookie; na prévia, as do vínculo.
 */
@Injectable()
export class PrismaDeclarationStore implements DeclarationStore {
  constructor(private readonly tenant: TenantTransaction) {}

  async lockParty({ weddingId, partyId }: { weddingId: string; partyId: string }) {
    const tx = this.tenant.client();
    await tx.$queryRaw`SELECT 1 FROM wedding_stats WHERE wedding_id = ${weddingId}::uuid FOR UPDATE`;
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM parties WHERE id = ${partyId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    return locked.length > 0;
  }

  async signers({ partyId }: { partyId: string }): Promise<PartySigner[]> {
    const guests = await this.tenant.client().guest.findMany({
      where: { partyId, deletedAt: null, isPlusOne: false, name: { not: null } },
      orderBy: [{ joinedPartyAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    });
    return guests.map(({ id, name }) => ({ id, name: name! }));
  }

  latestByGift({
    weddingId,
    partyId,
  }: {
    weddingId: string;
    partyId: string;
  }): Promise<PartyDeclaration[]> {
    return this.tenant.client().declaredGift.findMany({
      where: { weddingId, partyId, withdrawnAt: null, giftId: { not: null } },
      distinct: ['giftId'],
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: SELECT,
    });
  }

  byIdempotencyKey({
    weddingId,
    partyId,
    idempotencyKey,
  }: {
    weddingId: string;
    partyId: string;
    idempotencyKey: string;
  }) {
    return this.tenant.client().declaredGift.findFirst({
      where: { weddingId, partyId, idempotencyKey },
      select: { ...SELECT, requestHash: true },
    });
  }

  countSince({ weddingId, partyId, since }: { weddingId: string; partyId: string; since: Date }) {
    return this.tenant.client().declaredGift.count({
      where: { weddingId, partyId, createdAt: { gt: since } },
    });
  }

  async listedGift({ giftId, now }: { giftId: string; now: Date }) {
    const [row] = await this.tenant.client().$queryRaw<
      { gift: { title: string; hasKey: boolean } | null }[]
    >`SELECT party_listed_gift(${giftId}::uuid, ${now}::timestamptz) AS gift`;
    return row?.gift ?? null;
  }

  async create({ declaration }: Parameters<DeclarationStore['create']>[0]): Promise<boolean> {
    // createMany: o papel do grupo insere sem precisar do RETURNING. A chave
    // repetida (de outro grupo, que este não lê) não grava.
    const { count } = await this.tenant.client().declaredGift.createMany({
      data: [{ ...declaration, updatedAt: declaration.createdAt }],
      skipDuplicates: true,
    });
    return count === 1;
  }

  async markFirstDeclaration({ weddingId, now }: { weddingId: string; now: Date }) {
    const marked = await this.tenant.client().$executeRaw`
      UPDATE wedding_stats SET first_gift_declared_at = ${now}::timestamptz
      WHERE wedding_id = ${weddingId}::uuid AND first_gift_declared_at IS NULL`;
    return marked === 1;
  }

  active({
    weddingId,
    partyId,
    declarationId,
  }: {
    weddingId: string;
    partyId: string;
    declarationId: string;
  }): Promise<PartyDeclaration | null> {
    return this.tenant.client().declaredGift.findFirst({
      where: { id: declarationId, weddingId, partyId, withdrawnAt: null },
      select: SELECT,
    });
  }

  async withdraw({ declarationId, now }: { declarationId: string; now: Date }) {
    // SQL direto: o grupo só atualiza withdrawn_at e updated_at.
    const withdrawn = await this.tenant.client().$executeRaw`
      UPDATE declared_gifts SET withdrawn_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
      WHERE id = ${declarationId}::uuid AND withdrawn_at IS NULL`;
    return withdrawn === 1;
  }

  async notify({
    declarationId,
    notificationIds,
  }: {
    declarationId: string;
    notificationIds: string[];
  }): Promise<string[]> {
    const [{ recipients }] = await this.tenant.client().$queryRaw<[{ recipients: string[] }]>`
      SELECT notify_gift(${declarationId}::uuid, ${notificationIds}::uuid[])::text[] AS recipients`;
    return recipients;
  }

  async forgetNotification({ declarationId }: { declarationId: string }): Promise<void> {
    await this.tenant.client()
      .$executeRaw`SELECT withdraw_gift_notification(${declarationId}::uuid)`;
  }
}
