import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';

export const FROZEN_DURING_ACCOUNT_DELETION = 'frozenDuringAccountDeletion';
/** A extensão do OpenAPI que o front lê: a lista tem uma fonte só (484(8)). */
export const FROZEN_DURING_ACCOUNT_DELETION_EXTENSION = 'x-frozen-during-account-deletion';

/** `true` congela a rota toda; com `field`, só o pedido que manda o campo ligado. */
export type FrozenDuringAccountDeletionRule = true | { field: string };

/**
 * A rota fica congelada enquanto a pessoa está nos 7 dias da exclusão da conta
 * (Conta RN09): `409 ACCOUNT_DELETION_SCHEDULED { accessEndsAt }`. O guard global
 * é a fonte única; o OpenAPI leva `x-frozen-during-account-deletion: true`, ou
 * `{ field }` quando o resto da rota segue aberto (o aviso de chave Pix no texto,
 * Agradecimento RN11). Desistir e a resposta a contestação não usam este decorador.
 */
export const FrozenDuringAccountDeletion = (options?: { field: string }): MethodDecorator => {
  const rule: FrozenDuringAccountDeletionRule = options ? { field: options.field } : true;
  return applyDecorators(
    SetMetadata(FROZEN_DURING_ACCOUNT_DELETION, rule),
    ApiExtension(FROZEN_DURING_ACCOUNT_DELETION_EXTENSION, rule),
  );
};
