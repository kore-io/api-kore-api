import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '@/shared/database/tenant-transaction';
import type { PixKeyType } from '@/shared/kernel/pix/pix-key';
import type {
  PixKeyConfirmResult,
  PixKeyLockCause,
  PixKeyOwner,
  PixKeyRefusal,
  PixKeyRequestResult,
  PixKeyStore,
  RequestedBy,
} from '@/modules/gifts/application/ports/pix-key-store.port';
import type { PixKeyNoticeRow } from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import type { PixKeyKind, PixKeyRecord } from '@/modules/gifts/domain/pix-key-view';

interface RefusalRow {
  result: string;
  available_at: Date | null;
  cause: PixKeyLockCause | null;
}

const refusal = (row: RefusalRow): PixKeyRefusal =>
  row.result === 'recent_access_change'
    ? { result: 'recent_access_change', availableAt: row.available_at!, cause: row.cause! }
    : { result: row.result as 'not_owner' | 'blocked' | 'deletion_scheduled' | 'not_found' };

const firstWord = (name: string | null): string | null => name?.trim().split(/\s+/)[0] || null;

/** Na transação da requisição, com a RLS ligada: o kore_app só lê, e grava pelas funções. */
@Injectable()
export class PrismaPixKeyStore implements PixKeyStore {
  constructor(private readonly tenant: TenantTransaction) {}

  async request(input: Parameters<PixKeyStore['request']>[0]): Promise<PixKeyRequestResult> {
    const key = input.key;
    const [row] = await this.tenant.client().$queryRaw<
      (RefusalRow & {
        kind: PixKeyKind;
        key_masked: string;
        requested_at: Date;
        active_from: Date | null;
      })[]
    >`SELECT result, kind::text AS kind, key_masked, requested_at, active_from, available_at, cause
      FROM request_wedding_pix_key(${input.id}::uuid, ${input.weddingId}::uuid, ${key === null},
        ${key?.type ?? null}::pix_key_type, ${key?.encrypted ?? null}, ${key?.hash ?? null},
        ${key?.masked ?? null}, ${input.holderName}, ${input.city}, ${input.tokenHash},
        ${input.expiresAt}::timestamptz, ${input.now}::timestamptz, ${input.alertId}::uuid)`;
    if (row.result === 'ok') return { result: 'ok', kind: row.kind, keyMasked: row.key_masked };
    if (row.result === 'change_pending')
      return {
        result: 'change_pending',
        requestedAt: row.requested_at,
        activeFrom: row.active_from,
      };
    if (row.result === 'rate_limited') return { result: 'rate_limited' };
    return refusal(row);
  }

  async confirm({
    weddingId,
    tokenHash,
    now,
    alertId,
  }: Parameters<PixKeyStore['confirm']>[0]): Promise<PixKeyConfirmResult> {
    const [row] = await this.tenant.client().$queryRaw<
      (RefusalRow & {
        key_id: string;
        kind: PixKeyKind;
        status: 'active' | 'pending_activation';
        active_from: Date;
        key_masked: string;
        holder_name: string;
        city: string;
        first_activation: boolean;
      })[]
    >`SELECT result, key_id::text AS key_id, kind::text AS kind, status::text AS status,
             active_from, key_masked, holder_name, city, first_activation, available_at, cause
      FROM confirm_wedding_pix_key(${weddingId}::uuid, ${tokenHash}, ${now}::timestamptz,
                                   ${alertId}::uuid)`;
    if (row.result === 'ok')
      return {
        result: 'ok',
        id: row.key_id,
        kind: row.kind,
        status: row.status,
        activeFrom: row.active_from,
        keyMasked: row.key_masked,
        holderName: row.holder_name,
        city: row.city,
        firstActivation: row.first_activation,
      };
    if (row.result === 'expired') return { result: 'expired' };
    return refusal(row);
  }

  async addNotice({ notice }: { notice: PixKeyNoticeRow }): Promise<void> {
    // createMany não usa RETURNING: o app só grava nesta tabela.
    await this.tenant.client().pixKeyNotice.createMany({ data: [notice] });
  }

  async addCancelToken(input: Parameters<PixKeyStore['addCancelToken']>[0]): Promise<void> {
    await this.tenant.client().$executeRaw`
      SELECT add_pix_key_cancel_token(${input.id}::uuid, ${input.weddingId}::uuid,
        ${input.pixKeyId}::uuid, ${input.userId}::uuid, ${input.tokenHash},
        ${input.now}::timestamptz)`;
  }

  async rows({ weddingId }: { weddingId: string }): Promise<(PixKeyRecord & RequestedBy)[]> {
    // Só as colunas do GRANT: sem o cifrado e os hashes (RN16).
    const rows = await this.tenant.client().pixKey.findMany({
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
        requestedBy: { select: { name: true, email: true } },
      },
    });
    return rows.map(({ requestedBy, ...row }) => ({
      ...row,
      requestedByName: requestedBy?.name ?? null,
      requestedByEmail: requestedBy?.email ?? null,
    }));
  }

  async memberView({
    weddingId,
    now,
  }: {
    weddingId: string;
    now: Date;
  }): ReturnType<PixKeyStore['memberView']> {
    const [row] = await this.tenant.client().$queryRaw<
      {
        key_type: PixKeyType | null;
        key_masked: string;
        holder_name: string;
        city: string;
        active_from: Date | null;
        change_active_from: Date | null;
      }[]
    >`SELECT key_type::text AS key_type, key_masked, holder_name, city, active_from,
             change_active_from
      FROM member_pix_key_view(${weddingId}::uuid, ${now}::timestamptz)`;
    return {
      current: row?.key_type
        ? {
            keyType: row.key_type,
            keyMasked: row.key_masked,
            holderName: row.holder_name,
            city: row.city,
            activeFrom: row.active_from,
          }
        : null,
      changeActiveFrom: row?.change_active_from ?? null,
    };
  }

  async accessLock({
    weddingId,
    now,
    ownerChanges,
  }: {
    weddingId: string;
    now: Date;
    ownerChanges: boolean;
  }): ReturnType<PixKeyStore['accessLock']> {
    const [row] = await this.tenant.client().$queryRaw<
      { available_at: Date; cause: PixKeyLockCause }[]
    >`SELECT available_at, cause
      FROM my_pix_key_access_lock(${weddingId}::uuid, ${now}::timestamptz, ${ownerChanges})`;
    return row ? { availableAt: row.available_at, cause: row.cause } : null;
  }

  async owners({ weddingId }: { weddingId: string }): Promise<PixKeyOwner[]> {
    const client = this.tenant.client();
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
    return members.map(({ userId, user }) => {
      const firstName = firstWord(user.name);
      const partner = partners.find((item) => item.userId === userId) ?? partners[0];
      return {
        userId,
        email: user.email,
        firstName,
        displayName: firstName ?? firstWord(partner?.displayName ?? null) ?? user.email,
      };
    });
  }

  async weddingTimezone({ weddingId }: { weddingId: string }): Promise<string> {
    const wedding = await this.tenant.client().wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: { timezone: true },
    });
    return wedding.timezone ?? 'America/Sao_Paulo';
  }

  async supportSessionIsAdmin(): Promise<boolean> {
    const [row] = await this.tenant.client().$queryRaw<{ admin: boolean }[]>`
      SELECT support_session_is_admin() AS admin`;
    return row.admin;
  }
}
