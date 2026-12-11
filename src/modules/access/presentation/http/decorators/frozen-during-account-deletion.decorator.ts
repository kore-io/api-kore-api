import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';

export const FROZEN_DURING_ACCOUNT_DELETION = 'frozenDuringAccountDeletion';
/** A extensão do OpenAPI que o front lê: a lista tem uma fonte só (484(8)). */
export const FROZEN_DURING_ACCOUNT_DELETION_EXTENSION = 'x-frozen-during-account-deletion';

/**
 * A rota fica congelada enquanto a pessoa está nos 7 dias da exclusão da conta
 * (Conta RN09): `409 ACCOUNT_DELETION_SCHEDULED { accessEndsAt }`. O guard global
 * é a fonte única; o OpenAPI leva `x-frozen-during-account-deletion: true`.
 * Desistir e a resposta a contestação não usam este decorador.
 */
export const FrozenDuringAccountDeletion = (): MethodDecorator =>
  applyDecorators(
    SetMetadata(FROZEN_DURING_ACCOUNT_DELETION, true),
    ApiExtension(FROZEN_DURING_ACCOUNT_DELETION_EXTENSION, true),
  );
