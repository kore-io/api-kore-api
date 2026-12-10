import { Inject, Injectable } from '@nestjs/common';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  EVENT_STAFF_STORE,
  type EventStaffRevocation,
  type EventStaffStore,
} from '@/modules/access/application/ports/event-staff-store.port';

interface Fall {
  weddingId: string;
  actorUserId: string;
  ip: string | null;
  now: Date;
}

/** As quedas do acesso da equipe, na transação de quem as causou (RN04 e RN10). */
@Injectable()
export class RevokeEventStaff {
  constructor(
    @Inject(EVENT_STAFF_STORE) private readonly store: EventStaffStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  /** A colaboradora saiu ou foi removida: cai quem ela convidou. */
  async collaboratorLeft({ userId, ...fall }: Fall & { userId: string }): Promise<void> {
    const ids = await this.store.idsInvitedBy({ weddingId: fall.weddingId, userId });
    await this.revoke({ ids, reason: 'collaborator_left', ...fall });
  }

  /** Quem ganhou vínculo no casamento deixa de ser equipe dele. */
  async becameMember({
    userId,
    email,
    ...fall
  }: Fall & { userId: string; email: string }): Promise<void> {
    const ids = await this.store.idsOfPerson({ weddingId: fall.weddingId, userId, email });
    await this.revoke({ ids, reason: 'became_member', ...fall });
  }

  /**
   * O aceite de um convite novo encerrou o acesso anterior da pessoa, na função
   * do banco: aqui só o registro (RN13; decisão 467(1)).
   */
  replacedByNewInvite({ ids, ...fall }: Fall & { ids: string[] }): Promise<void> {
    return this.record({ ids, reason: 'replaced_by_new_invite', ...fall });
  }

  private async revoke({
    ids,
    reason,
    ...fall
  }: Fall & { ids: string[]; reason: NonNullable<EventStaffRevocation> }): Promise<void> {
    if (ids.length === 0) return;
    await this.store.revoke({ ids, reason, now: fall.now });
    await this.record({ ids, reason, ...fall });
  }

  private async record({
    ids,
    reason,
    weddingId,
    actorUserId,
    ip,
  }: Fall & { ids: string[]; reason: NonNullable<EventStaffRevocation> }): Promise<void> {
    for (const id of ids)
      await this.log.record({
        entry: {
          action: 'event_staff.revoked',
          actorKind: 'user',
          actorUserId,
          weddingId,
          entityType: 'event_staff_access',
          entityId: id,
          // No acesso substituído quem age é a própria pessoa, como equipe (410(4)).
          data: {
            reason,
            ...(reason === 'replaced_by_new_invite' ? { actorRole: 'event_staff' } : {}),
          },
          ...(ip ? { ip } : {}),
        },
      });
  }
}
