import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '@/shared/storage/application/object-storage.port';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  deleteSiteImageObjects,
  purgeWeddingData,
} from '@/modules/access/infrastructure/backoffice/wedding-purge';
import { plannerLeftNoticesOf } from '@/modules/access/infrastructure/persistence/planner-left-notices';
import { pixKeyOwners } from '@/modules/gifts/infrastructure/persistence/pix-key-owners';
import type {
  AccountDeletionExecutionStore,
  AccountDeletionRequestHold,
  DepartedContact,
  DroppedKey,
  LeftWedding,
  LockedTombstone,
  OrganizationSuccession,
  RemovedAccess,
  RevokedStaffAccess,
} from '@/modules/billing/application/ports/account-deletion-execution.store.port';
import type { AccountDeletionHoldKind } from '@/modules/billing/application/ports/account-deletion-preview.reader.port';
import { hasInstallmentsToCome } from './installments-to-come';
import { readRequestHolds } from './request-holds';

export const WEDDING_PURGED_ACTION = 'wedding.purged';

const day = (value: Date) => value.toISOString().slice(0, 10);
const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] ?? '';

/**
 * Pela conexão do backoffice: o job atravessa as contas, e o que muda passa pelas
 * funções do banco (a ordem de trava e a RLS das tabelas novas são delas).
 */
@Injectable()
export class PrismaAccountDeletionExecutionStore implements AccountDeletionExecutionStore {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
  ) {}

  async dueRequestIds({ today }: { today: string }): Promise<string[]> {
    const rows = await this.transaction.run(
      (tx) =>
        tx.$queryRaw<{ id: string }[]>`SELECT account_deletion_due(${today}::date)::text AS id`,
    );
    return rows.map((row) => row.id);
  }

  async eveRequestIds({ today }: { today: string }): Promise<string[]> {
    const rows = await this.transaction.run(
      (tx) =>
        tx.$queryRaw<{ id: string }[]>`SELECT account_deletion_eve_due(${today}::date)::text AS id`,
    );
    return rows.map((row) => row.id);
  }

  async markEve({
    requestId,
    now,
  }: {
    requestId: string;
    now: Date;
  }): ReturnType<AccountDeletionExecutionStore['markEve']> {
    const [{ marked }] = await this.db().$queryRaw<{ marked: boolean }[]>`
      SELECT mark_account_deletion_eve(${requestId}::uuid, ${now}::timestamptz) AS marked`;
    if (!marked) return null;
    const request = await this.db().accountDeletionRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: { accessEndsOn: true, user: { select: { email: true, name: true, status: true } } },
    });
    if (!request.user.email) return null;
    return {
      email: request.user.email,
      firstName: firstName(request.user.name),
      accessEndsOn: day(request.accessEndsOn),
      blocked: request.user.status !== 'active',
    };
  }

  async plannerLeftNotices({
    requestId,
  }: {
    requestId: string;
  }): Promise<{ weddingId: string; notices: Awaited<ReturnType<typeof plannerLeftNoticesOf>> }[]> {
    const request = await this.db().accountDeletionRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: { userId: true },
    });
    const collaborating = await this.db().membership.findMany({
      where: {
        userId: request.userId,
        role: 'collaborator',
        removedAt: null,
        // Casamento bloqueado: o e-mail "a cerimonialista saiu" não sai (Bloqueado RN06).
        wedding: { blockedAt: null },
      },
      orderBy: { weddingId: 'asc' },
      select: { weddingId: true },
    });
    const result = [];
    for (const { weddingId } of collaborating)
      result.push({
        weddingId,
        notices: await plannerLeftNoticesOf({
          client: this.db(),
          weddingId,
          userId: request.userId,
        }),
      });
    return result;
  }

  async removeAccess({
    requestId,
    now,
    today,
  }: {
    requestId: string;
    now: Date;
    today: string;
  }): Promise<RemovedAccess> {
    const [row] = await this.db().$queryRaw<
      {
        result: string;
        user_id: string | null;
        email: string | null;
        name: string | null;
        left_weddings: LeftWedding[] | null;
        dropped_keys: DroppedKey[] | null;
        revoked_staff: RevokedStaffAccess[] | null;
      }[]
    >`SELECT result, user_id::text AS user_id, email, name, left_weddings, dropped_keys,
             revoked_staff
      FROM remove_account_access(${requestId}::uuid, ${now}::timestamptz, ${today}::date)`;
    if (row.result === 'ok')
      return {
        result: 'ok',
        userId: row.user_id!,
        email: row.email,
        name: row.name,
        leftWeddings: row.left_weddings ?? [],
        droppedKeys: row.dropped_keys ?? [],
        revokedStaff: row.revoked_staff ?? [],
      };
    return { result: row.result === 'not_found' ? 'not_found' : 'not_due' };
  }

  async moveContacts({ userId }: { userId: string }): Promise<DepartedContact[]> {
    const rows = await this.db().$queryRaw<
      {
        wedding_id: string;
        left_owner: boolean;
        to_user_id: string | null;
        to_email: string | null;
        to_name: string | null;
        money_pending: boolean;
      }[]
    >`SELECT wedding_id::text AS wedding_id, left_owner, to_user_id::text AS to_user_id, to_email,
             to_name, money_pending
      FROM move_departed_contacts(${userId}::uuid)`;
    return rows.map((row) => ({
      weddingId: row.wedding_id,
      movedTo:
        row.to_user_id && row.to_email
          ? { userId: row.to_user_id, email: row.to_email, name: row.to_name }
          : null,
      leftOwner: row.left_owner,
      moneyPending: row.money_pending,
    }));
  }

  async promoteSuccessors({
    requestId,
    userId,
    now,
  }: {
    requestId: string;
    userId: string;
    now: Date;
  }): Promise<OrganizationSuccession[]> {
    const rows = await this.db().$queryRaw<
      {
        result: string;
        organization_id: string;
        successor_id: string | null;
        member_ids: string[];
      }[]
    >`SELECT result, organization_id::text AS organization_id, successor_id::text AS successor_id,
             member_ids::text[] AS member_ids
      FROM promote_organization_successor(${requestId}::uuid, ${userId}::uuid, ${now}::timestamptz)`;
    const firstName = (name: string | null) => (name ?? '').trim().split(/\s+/)[0] ?? '';
    const result: OrganizationSuccession[] = [];
    for (const row of rows) {
      const organization = await this.db().organization.findUniqueOrThrow({
        where: { id: row.organization_id },
        select: { name: true },
      });
      const people = await this.db().user.findMany({
        where: { id: { in: row.member_ids } },
        select: { id: true, email: true, name: true },
      });
      const members = people.flatMap((person) =>
        person.email
          ? [{ userId: person.id, email: person.email, firstName: firstName(person.name) }]
          : [],
      );
      const successor = members.find((member) => member.userId === row.successor_id);
      result.push({
        result: row.result === 'promoted' ? 'promoted' : 'ownerless',
        organizationId: row.organization_id,
        organizationName: organization.name,
        successor: successor ? { userId: successor.userId, firstName: successor.firstName } : null,
        members,
      });
    }
    return result;
  }

  async openDeadlineAlerts({ now }: { now: Date }): Promise<number> {
    const [row] = await this.db().$queryRaw<{ opened: number }[]>`
      SELECT alert_data_subject_deadlines(${now}::timestamptz) AS opened`;
    return row.opened;
  }

  async markAnswered({ requestId, now }: { requestId: string; now: Date }): Promise<boolean> {
    return this.transaction.run(async (tx) => {
      const [row] = await tx.$queryRaw<{ answered: boolean }[]>`
        SELECT data_subject_request_answered(${requestId}::uuid, ${now}::timestamptz) AS answered`;
      return row.answered;
    });
  }

  async openEmailFailedAlert({ requestId }: { requestId: string }): Promise<void> {
    await this.transaction.run(
      (tx) =>
        tx.$executeRaw`
        INSERT INTO alerts (id, type, entity_type, entity_id, data)
        VALUES (${uuidV7()}::uuid, 'data_subject_email_failed'::alert_type, 'user',
                (SELECT r.user_id::text FROM account_deletion_requests r
                 WHERE r.id = ${requestId}::uuid),
                ${JSON.stringify({ requestId })}::jsonb)
        ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open' DO NOTHING`,
    );
  }

  async keepClosingEmail({ userId, email }: { userId: string; email: string }): Promise<boolean> {
    const encrypted = await this.cipher.encrypt({
      plaintext: email,
      context: { table: 'referrers', column: 'closing_email_encrypted' },
    });
    const [row] = await this.db().$queryRaw<{ kept: boolean }[]>`
      SELECT keep_closing_email(${userId}::uuid, ${encrypted}) AS kept`;
    return row.kept;
  }

  async pixKeyAudience({
    weddingId,
  }: {
    weddingId: string;
  }): Promise<{ owners: Awaited<ReturnType<typeof pixKeyOwners>>; timezone: string }> {
    const wedding = await this.db().wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: { timezone: true },
    });
    return {
      owners: await pixKeyOwners({ client: this.db(), weddingId }),
      timezone: wedding.timezone ?? 'America/Sao_Paulo',
    };
  }

  async addPixKeyNotice({
    notice,
  }: Parameters<AccountDeletionExecutionStore['addPixKeyNotice']>[0]): Promise<void> {
    await this.db().pixKeyNotice.createMany({ data: [notice] });
  }

  async lockTombstone({ requestId }: { requestId: string }): Promise<LockedTombstone> {
    const [row] = await this.db().$queryRaw<
      {
        result: string;
        user_id: string | null;
        wedding_ids: string[] | null;
        email: string | null;
        name: string | null;
      }[]
    >`SELECT result, user_id::text AS user_id, wedding_ids::text[] AS wedding_ids, email, name
      FROM lock_account_tombstone(${requestId}::uuid)`;
    if (row.result !== 'ok' || !row.email) return { result: 'not_pending' };
    return {
      result: 'ok',
      userId: row.user_id!,
      weddingIds: row.wedding_ids ?? [],
      email: row.email,
      name: row.name,
    };
  }

  holds({
    requestId,
    now,
  }: {
    requestId: string;
    now: Date;
  }): Promise<AccountDeletionRequestHold[]> {
    return readRequestHolds({ db: this.db(), requestId, now });
  }

  async setHold({
    requestId,
    kind,
    until,
  }: {
    requestId: string;
    kind: AccountDeletionHoldKind;
    until: Date | null;
  }): Promise<boolean> {
    const [{ first }] = await this.db().$queryRaw<{ first: boolean }[]>`
      SELECT set_account_deletion_hold(${requestId}::uuid, ${kind}, ${until}::timestamptz) AS first`;
    return first;
  }

  async purgeWedding({
    weddingId,
    requestId,
    now,
  }: {
    weddingId: string;
    requestId: string;
    now: Date;
  }): Promise<boolean> {
    const tx = this.db();
    // Já travado pela função (a ordem única); confere de novo que o casamento é do pedido.
    const [wedding] = await tx.$queryRaw<{ status: string; request: string | null }[]>`
      SELECT status::text AS status, account_deletion_request_id::text AS request
      FROM weddings WHERE id = ${weddingId}::uuid FOR UPDATE`;
    if (!wedding || wedding.status === 'purged' || wedding.request !== requestId) return false;
    const imageKeyTokens = await purgeWeddingData({ tx, weddingId, now });
    // Dentro da transação, com o casamento travado: se o armazenamento falhar, o erro
    // desfaz o expurgo e a rotina tenta de novo no dia seguinte (como a retenção).
    await deleteSiteImageObjects({ storage: this.storage, imageKeyTokens });
    await tx.applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action: WEDDING_PURGED_ACTION,
        actorKind: 'system',
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data: { reason: 'account_deletion', status: wedding.status },
      },
    });
    return true;
  }

  async tombstone({ requestId, now }: { requestId: string; now: Date }): Promise<void> {
    await this.db().$executeRaw`
      SELECT tombstone_account(${requestId}::uuid, ${now}::timestamptz)`;
  }

  async installmentsToCome({ userId }: { userId: string }): Promise<boolean> {
    return hasInstallmentsToCome({ db: this.db(), userId });
  }

  async log({
    action,
    weddingId,
    entityType,
    entityId,
    data,
    now,
  }: Parameters<AccountDeletionExecutionStore['log']>[0]): Promise<void> {
    await this.db().applicationLog.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        action,
        actorKind: 'system',
        ...(weddingId ? { weddingId } : {}),
        entityType,
        entityId,
        data: data as never,
      },
    });
  }

  async openFailedAlert({ requestId, error }: { requestId: string; error: string }): Promise<void> {
    // Fora das transações do job (a que falhou foi desfeita): a sua própria.
    await this.transaction.run(
      (tx) =>
        tx.$executeRaw`
        INSERT INTO alerts (id, type, entity_type, entity_id, data)
        VALUES (${uuidV7()}::uuid, 'purge_failed'::alert_type, 'account_deletion_request',
                ${requestId}, ${JSON.stringify({ error })}::jsonb)
        ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open' DO NOTHING`,
    );
  }

  async openContactMissingAlert({ weddingId }: { weddingId: string }): Promise<void> {
    await this.db().$executeRaw`
      INSERT INTO alerts (id, type, wedding_id, entity_type, entity_id)
      VALUES (${uuidV7()}::uuid, 'wedding_contact_missing'::alert_type, ${weddingId}::uuid,
              'wedding', ${weddingId})
      ON CONFLICT (type, entity_type, entity_id) WHERE status = 'open' DO NOTHING`;
  }

  private db() {
    return this.transaction.client();
  }
}
