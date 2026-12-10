import { SetMetadata } from '@nestjs/common';

export const READ_ONLY_ROUTE = 'readOnlyRoute';

/**
 * Um POST que só lê: passa pelo WeddingWriteGuard e pelo SupportSessionGuard
 * (Check-in RN12; decisão 407(3)). É só do `check-in/lookup`, que leva o token
 * no corpo; um teste falha se outra rota o usar.
 */
export const ReadOnlyRoute = () => SetMetadata(READ_ONLY_ROUTE, true);
