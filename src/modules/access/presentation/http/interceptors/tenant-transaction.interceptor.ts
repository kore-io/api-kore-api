import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, lastValueFrom, type Observable } from 'rxjs';
import {
  EventDayActor,
  type EventStaffAccessMode,
} from '@/modules/access/application/services/event-day-actor.service';
import { WeddingScope } from '@/modules/access/application/services/wedding-scope.service';
import { WeddingNotFoundError } from '@/modules/access/domain/access.errors';
import type { MembershipRole } from '@/modules/access/domain/weddings/wedding-authorization';
import { toHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import type { AuthenticatedRequest } from '@/modules/access/presentation/http/authenticated-request';
import { EVENT_STAFF_ROUTE } from '@/modules/access/presentation/http/decorators/event-staff-route.decorator';
import { SNAPSHOT_READ } from '@/modules/access/presentation/http/decorators/snapshot-read.decorator';
import { OWN_TRANSACTIONS } from '@/modules/access/presentation/http/decorators/own-transactions.decorator';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WeddingScopedRequest extends AuthenticatedRequest {
  /** O papel da pessoa no casamento da rota, já conferido (RN01 de Papéis). */
  weddingRole?: MembershipRole;
}

/**
 * Toda requisição autenticada roda numa transação com SET LOCAL app.user_id
 * (decisão 153). Nas rotas de um casamento (:weddingId), também app.wedding_id,
 * e a pessoa precisa de vínculo ativo: sem ele, 404 (RN01 de Papéis), para não
 * revelar que o casamento existe. O acesso de um membro conta como atividade
 * do casamento (RN13 de Convites). Nas rotas marcadas com @EventStaffRoute(), a
 * equipe do evento também entra, pelo EventDayActor. Com @SnapshotRead(), a rota
 * lê tudo no mesmo instante.
 */
@Injectable()
export class TenantTransactionInterceptor implements NestInterceptor {
  constructor(
    private readonly scope: WeddingScope,
    private readonly reflector: Reflector,
    private readonly eventDay: EventDayActor,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler<unknown>): Observable<unknown> {
    const request = context.switchToHttp().getRequest<WeddingScopedRequest>();
    const auth = request.auth;
    if (!auth) return next.handle();

    const params = request.params as Record<string, string | undefined>;
    const weddingId = params.weddingId;
    if (weddingId !== undefined && !UUID.test(weddingId))
      throw toHttpError(new WeddingNotFoundError());
    // A rota abre as próprias transações, curtas, pelo WeddingScope.
    if (this.reflector.get<boolean>(OWN_TRANSACTIONS, context.getHandler())) return next.handle();

    const work = async ({ role }: { role: MembershipRole | null }): Promise<unknown> => {
      if (role) request.weddingRole = role;
      return lastValueFrom(next.handle(), { defaultValue: undefined });
    };
    const staff = this.reflector.get<EventStaffAccessMode | undefined>(
      EVENT_STAFF_ROUTE,
      context.getHandler(),
    );
    const { userId } = auth;
    const running =
      staff && weddingId !== undefined
        ? this.eventDay.run({ userId, weddingId, staff, work })
        : this.reflector.get<boolean>(SNAPSHOT_READ, context.getHandler())
          ? this.scope.readSnapshot({ userId, weddingId, work })
          : this.scope.run({ userId, weddingId, work });

    return from(
      running.catch((error: unknown) => {
        throw toHttpError(error);
      }),
    );
  }
}
