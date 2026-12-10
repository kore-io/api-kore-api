import { Injectable } from '@nestjs/common';
import {
  EventStaffTransactionRevokedError,
  TenantTransaction,
} from '@/shared/database/tenant-transaction';
import {
  WeddingActionForbiddenError,
  WeddingNotFoundError,
} from '@/modules/access/domain/access.errors';
import type { MembershipRole } from '@/modules/access/domain/weddings/wedding-authorization';
import { WeddingScope } from './wedding-scope.service';

/** O que a rota do Dia do evento faz com quem é da equipe (decisão 407). */
export type EventStaffAccessMode = 'allowed' | 'forbidden';

/**
 * Quem é a pessoa numa rota do Dia do evento aberta à equipe, num lugar só: com
 * vínculo, a transação de sempre; sem ele, a da equipe, se o acesso vale agora
 * (o banco confere a janela, a revogação, o bloqueio e a exclusão). Senão, 404,
 * como quem não tem vínculo (Equipe do evento RN07).
 */
@Injectable()
export class EventDayActor {
  constructor(
    private readonly scope: WeddingScope,
    private readonly tenant: TenantTransaction,
  ) {}

  async run<T>({
    userId,
    weddingId,
    staff,
    work,
  }: {
    userId: string;
    weddingId: string;
    staff: EventStaffAccessMode;
    work: ({ role }: { role: MembershipRole | null }) => Promise<T>;
  }): Promise<T> {
    let member = false;
    try {
      return await this.scope.run({
        userId,
        weddingId,
        work: (context) => {
          member = true;
          return work(context);
        },
      });
    } catch (error) {
      if (member || !(error instanceof WeddingNotFoundError)) throw error;
    }
    try {
      return await this.tenant.runAsEventStaff({
        userId,
        weddingId,
        now: new Date(),
        work: () => {
          if (staff === 'forbidden') throw new WeddingActionForbiddenError();
          return work({ role: null });
        },
      });
    } catch (error) {
      if (error instanceof EventStaffTransactionRevokedError) throw new WeddingNotFoundError();
      throw error;
    }
  }
}
