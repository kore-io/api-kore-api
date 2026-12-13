import { Inject, Injectable, Logger } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import {
  COLLABORATION_NOTICE_MAILER,
  type CollaborationNoticeMailer,
} from '@/modules/access/application/ports/collaboration-notice-mailer.port';
import {
  PIX_KEY_NOTICE_SIGNAL,
  type PixKeyNoticeSignal,
} from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { PixKeyDropNotices } from '@/modules/gifts/application/pix-key/pix-key-drop-notices.service';
import {
  ACCOUNT_DELETION_EXECUTION_STORE,
  type AccountDeletionExecutionStore,
} from '@/modules/billing/application/ports/account-deletion-execution.store.port';
import {
  ACCOUNT_DELETION_MAILER,
  type AccountDeletionMailer,
} from '@/modules/billing/application/ports/account-deletion-mailer.port';
import { strongestHold } from '@/modules/billing/domain/account-deletion/hold-priority';

const logger = new Logger('AccountDeletion');

export interface AccountDeletionTally {
  eve: number;
  accessRemoved: number;
  completed: number;
  waiting: number;
  failed: number;
  /** Os Alert do prazo de 15 dias dos pedidos do titular, abertos nesta rodada. */
  deadlines: number;
}

/**
 * O fim dos 7 dias da exclusão da conta (Conta RN10 a RN13), na rotina diária do
 * worker, com o relógio injetado. Cada pedido por si, em duas etapas que se repetem
 * sem efeito (a segunda roda de novo a cada dia enquanto uma trava a segura):
 * 1. o acesso sai, com a conta `deleted` e os vínculos encerrados pelo caminho de
 *    sair do casamento;
 * 2. a lápide, quando nenhuma trava da Retenção RN06 a segura: expurga os
 *    casamentos marcados e apaga o que identifica a pessoa.
 * Cada etapa trava na ordem única do pedido e do Cancelar (e-mail, Wedding,
 * Payment, Referrer, User, pedido) e reconfere sob a trava, então o job e o Cancelar
 * em paralelo se enfileiram. Um erro pula o pedido e abre o `Alert purge_failed`.
 */
@Injectable()
export class ExecuteAccountDeletions {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(ACCOUNT_DELETION_EXECUTION_STORE) private readonly store: AccountDeletionExecutionStore,
    @Inject(ACCOUNT_DELETION_MAILER) private readonly mailer: AccountDeletionMailer,
    @Inject(COLLABORATION_NOTICE_MAILER) private readonly collaboration: CollaborationNoticeMailer,
    @Inject(PIX_KEY_NOTICE_SIGNAL) private readonly pixSignal: PixKeyNoticeSignal,
    private readonly pixNotices: PixKeyDropNotices,
  ) {}

  async execute({ now }: { now: Date }): Promise<AccountDeletionTally> {
    const tally: AccountDeletionTally = {
      eve: 0,
      accessRemoved: 0,
      completed: 0,
      waiting: 0,
      failed: 0,
      deadlines: 0,
    };
    const today = localDate({ at: now, timezone: DEFAULT_TIMEZONE });
    for (const requestId of await this.store.eveRequestIds({ today })) {
      try {
        if (await this.eve({ requestId, now })) tally.eve++;
      } catch (error) {
        logger.warn(`Aviso da véspera de ${requestId} pulado: ${(error as Error).name}`);
      }
    }
    for (const requestId of await this.store.dueRequestIds({ today })) {
      try {
        const removed = await this.removeAccess({ requestId, now, today });
        if (removed) tally.accessRemoved++;
        const state = await this.tombstone({ requestId, now });
        if (state === 'completed') tally.completed++;
        if (state === 'waiting') tally.waiting++;
      } catch (error) {
        tally.failed++;
        const name = (error as Error).name;
        logger.warn(`Exclusão de ${requestId} pulada: ${name}`);
        await this.store.openFailedAlert({ requestId, error: name }).catch(() => undefined);
      }
    }
    try {
      tally.deadlines = await this.transaction.run(() => this.store.openDeadlineAlerts({ now }));
    } catch (error) {
      logger.warn(`Alert do prazo de resposta pulado: ${(error as Error).name}`);
    }
    return tally;
  }

  private eve({ requestId, now }: { requestId: string; now: Date }): Promise<boolean> {
    return this.transaction.run(async () => {
      const target = await this.store.markEve({ requestId, now });
      if (!target) return false;
      this.transaction.schedule(() =>
        this.mailer.eve({
          notice: {
            to: target.email,
            firstName: target.firstName,
            accessEndsOn: target.accessEndsOn,
            blocked: target.blocked,
          },
          now,
        }),
      );
      return true;
    });
  }

  /** Etapa 1 (RN10). Falso quando o Cancelar chegou primeiro ou o acesso já tinha saído. */
  private removeAccess({
    requestId,
    now,
    today,
  }: {
    requestId: string;
    now: Date;
    today: string;
  }): Promise<boolean> {
    return this.transaction.run(async () => {
      // Antes: depois da saída, o Referrer já não está ativo e a RLS não mostra o casamento.
      const plannerNotices = await this.store.plannerLeftNotices({ requestId, now });
      const removed = await this.store.removeAccess({ requestId, now, today });
      if (removed.result !== 'ok') return false;
      const { userId } = removed;
      // A assessoria da dona que saiu (484(15)(B)): a sucessora vira dona, ou o Admin é avisado.
      for (const succession of await this.store.promoteSuccessors({ requestId, userId, now })) {
        if (succession.result === 'promoted' && succession.successor) {
          const successor = succession.successor;
          await this.store.log({
            action: 'organization.owner_succeeded',
            entityType: 'organization',
            entityId: succession.organizationId,
            data: { successorUserId: successor.userId, previousOwnerUserId: userId },
            now,
          });
          for (const member of succession.members)
            this.transaction.schedule(() =>
              this.mailer.organizationOwnerChanged({
                notice: {
                  to: member.email,
                  firstName: member.firstName,
                  organizationName: succession.organizationName,
                  role: member.userId === successor.userId ? 'successor' : 'member',
                  successorFirstName: successor.firstName,
                },
              }),
            );
        } else {
          await this.store.log({
            action: 'organization.ownerless',
            entityType: 'organization',
            entityId: succession.organizationId,
            data: { previousOwnerUserId: userId },
            now,
          });
        }
      }
      // Antes da lápide: o e-mail que o repasse de encerramento ainda vai usar (RN15).
      if (removed.email) await this.store.keepClosingEmail({ userId, email: removed.email });

      for (const left of removed.leftWeddings)
        await this.store.log({
          action: 'membership.left',
          weddingId: left.weddingId,
          entityType: 'membership',
          entityId: left.membershipId,
          data: { membershipId: left.membershipId, role: left.role, reason: 'account_deleted' },
          now,
        });
      await this.moveContacts({ userId, now });
      for (const staff of removed.revokedStaff)
        await this.store.log({
          action: 'event_staff.revoked',
          weddingId: staff.weddingId,
          entityType: 'event_staff_access',
          entityId: staff.id,
          data: { reason: staff.reason },
          now,
        });
      for (const key of removed.droppedKeys) {
        await this.store.log({
          action: 'pix_key.canceled',
          weddingId: key.weddingId,
          entityType: 'pix_key',
          entityId: key.pixKeyId,
          data: { reason: 'requester_removed', kind: key.kind, keyMasked: key.keyMasked },
          now,
        });
        const audience = await this.store.pixKeyAudience({ weddingId: key.weddingId });
        const notices = await this.pixNotices.seal({
          weddingId: key.weddingId,
          dropped: {
            pixKeyId: key.pixKeyId,
            kind: key.kind,
            keyMasked: key.keyMasked,
            owners: audience.owners,
            timezone: audience.timezone,
          },
          reason: 'requester_removed',
          now,
        });
        for (const notice of notices) await this.store.addPixKeyNotice({ notice });
        if (notices.length > 0)
          this.transaction.schedule(() => this.pixSignal.send({ weddingId: key.weddingId }));
      }
      await this.store.log({
        action: 'user.access_removed',
        entityType: 'user',
        entityId: userId,
        data: {},
        now,
      });

      // "A cerimonialista saiu", só dos casamentos de que ela saiu como colaboradora.
      const collaborating = new Set(
        removed.leftWeddings.filter((left) => left.role === 'collaborator').map((l) => l.weddingId),
      );
      const notices = plannerNotices
        .filter((item) => collaborating.has(item.weddingId))
        .flatMap((item) => item.notices);
      if (notices.length > 0)
        this.transaction.schedule(async () => {
          for (const notice of notices) await this.collaboration.plannerLeft({ notice });
        });
      return true;
    });
  }

  /**
   * O contato do casamento (RN12; 484(14) e 496(2)): passa a um dono, que é avisado; sem
   * dono, fica nulo e, havendo dinheiro pendente, o Admin é avisado.
   */
  private async moveContacts({ userId, now }: { userId: string; now: Date }): Promise<void> {
    for (const contact of await this.store.moveContacts({ userId })) {
      const { weddingId, movedTo, leftOwner, moneyPending } = contact;
      await this.store.log({
        action: movedTo ? 'wedding.contact_repointed' : 'wedding.contact_cleared',
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data: movedTo ? { toUserId: movedTo.userId } : { moneyPending },
        now,
      });
      if (movedTo) {
        const firstName = (movedTo.name ?? '').trim().split(/\s+/)[0] ?? '';
        this.transaction.schedule(() =>
          this.mailer.contactMoved({ notice: { to: movedTo.email, firstName, leftOwner } }),
        );
      } else if (moneyPending) await this.store.openContactMissingAlert({ weddingId });
    }
  }

  /** Etapa 2 (RN11 e RN13): a lápide, ou a espera pela trava. */
  private tombstone({
    requestId,
    now,
  }: {
    requestId: string;
    now: Date;
  }): Promise<'completed' | 'waiting' | 'none'> {
    return this.transaction.run(async () => {
      const locked = await this.store.lockTombstone({ requestId });
      if (locked.result !== 'ok') return 'none';
      const firstName = (locked.name ?? '').trim().split(/\s+/)[0] ?? '';
      const holds = await this.store.holds({ requestId, now });
      const strongest = strongestHold(holds);
      if (strongest) {
        const first = await this.store.setHold({ requestId, ...strongest });
        if (first)
          this.transaction.schedule(() =>
            this.mailer.accessEnded({
              notice: {
                to: locked.email,
                firstName,
                hold: {
                  kind: strongest.kind,
                  until: strongest.until?.toISOString().slice(0, 10) ?? null,
                },
              },
              now,
            }),
          );
        return 'waiting';
      }
      // O casamento do único dono sai junto, com o acesso já fora (RN13).
      for (const weddingId of locked.weddingIds)
        await this.store.purgeWedding({ weddingId, requestId, now });
      // O endereço que voltou ao contato de um casamento durante a espera pela trava.
      await this.moveContacts({ userId: locked.userId, now });
      const keepsEmailForPayouts = await this.store.installmentsToCome({ userId: locked.userId });
      await this.store.tombstone({ requestId, now });
      await this.store.log({
        action: 'user.deleted',
        entityType: 'user',
        entityId: locked.userId,
        data: {},
        now,
      });
      this.transaction.schedule(() =>
        this.mailer.completed({
          notice: { to: locked.email, firstName, keepsEmailForPayouts },
        }),
      );
      return 'completed';
    });
  }
}
