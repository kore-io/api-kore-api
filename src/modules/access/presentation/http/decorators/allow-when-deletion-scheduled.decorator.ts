import { SetMetadata } from '@nestjs/common';

export const ALLOW_WHEN_DELETION_SCHEDULED = 'allowWhenDeletionScheduled';

/**
 * Escrita liberada com a exclusão agendada, mas **não** com o bloqueio: o
 * Desistir do CDC no casamento que sai com a conta de quem era o único dono
 * (Conta RN09; 475, A8). A exclusão da conta não fecha o prazo de desistir.
 */
export const AllowWhenDeletionScheduled = () => SetMetadata(ALLOW_WHEN_DELETION_SCHEDULED, true);
