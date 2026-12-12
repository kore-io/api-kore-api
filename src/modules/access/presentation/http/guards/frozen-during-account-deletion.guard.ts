import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ACCOUNT_DELETION_STATE,
  type AccountDeletionState,
} from '@/modules/access/application/ports/account-deletion-state.port';
import { accessEndsAt } from '@/modules/access/domain/account/account-deletion';
import type { AuthenticatedRequest } from '@/modules/access/presentation/http/authenticated-request';
import {
  FROZEN_DURING_ACCOUNT_DELETION,
  type FrozenDuringAccountDeletionRule,
} from '@/modules/access/presentation/http/decorators/frozen-during-account-deletion.decorator';

/**
 * Recusa as rotas marcadas com `@FrozenDuringAccountDeletion()` a quem tem um
 * pedido de exclusão aberto (Conta RN09). Roda depois da sessão e antes do
 * WeddingWriteGuard e da validação do corpo, então vale também nas rotas com
 * `weddingId` (pagar, convidar). Na regra por campo, olha o corpo ainda cru:
 * sem o campo ligado, a rota segue.
 */
@Injectable()
export class FrozenDuringAccountDeletionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(ACCOUNT_DELETION_STATE) private readonly state: AccountDeletionState,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const frozen = this.reflector.getAllAndOverride<FrozenDuringAccountDeletionRule | undefined>(
      FROZEN_DURING_ACCOUNT_DELETION,
      [context.getHandler(), context.getClass()],
    );
    if (!frozen) return true;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const { auth } = request;
    if (!auth) return true;
    if (frozen !== true && !(request.body as Record<string, unknown> | undefined)?.[frozen.field])
      return true;
    const endsOn = await this.state.openEndsOn({ userId: auth.userId });
    if (!endsOn) return true;
    throw new ConflictException({
      statusCode: 409,
      error: 'ACCOUNT_DELETION_SCHEDULED',
      message: 'The account deletion is scheduled.',
      accessEndsAt: accessEndsAt({ endsOn }).toISOString(),
    });
  }
}
