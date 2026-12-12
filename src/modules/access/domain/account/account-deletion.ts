/** Excluir a conta (Conta RN08, RN09, RN14 e RN17; decisões 471 e 484). */

/** RN09: sete dias para desistir; o acesso sai no fim deles. */
export const ACCOUNT_DELETION_GRACE_DAYS = 7;
/** O dia do fim do acesso é o de Brasília, qualquer que seja o fuso do casamento (S5). */
export const ACCOUNT_DELETION_TIMEZONE = 'America/Sao_Paulo';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** AAAA-MM-DD de hoje em Brasília mais os 7 dias da carência. */
export function accountDeletionEndsOn({ now }: { now: Date }): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: ACCOUNT_DELETION_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const base = new Date(`${today}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + ACCOUNT_DELETION_GRACE_DAYS);
  return base.toISOString().slice(0, 10);
}

/**
 * S5: o `accessEndsAt` do contrato é 00:00 de Brasília do dia do fim (Brasília
 * não tem horário de verão desde 2019: -03:00), por exemplo
 * `2027-03-18T03:00:00Z`.
 */
export function accessEndsAt({ endsOn }: { endsOn: string | Date }): Date {
  const day = typeof endsOn === 'string' ? endsOn : endsOn.toISOString().slice(0, 10);
  if (!DAY.test(day)) throw new Error(`Dia inválido: ${day}`);
  return new Date(`${day}T00:00:00-03:00`);
}

/** O e-mail digitado confere com o da conta (475, A6), sem diferenciar maiúsculas. */
export function emailConfirmationMatches({
  typed,
  email,
}: {
  typed: string;
  email: string;
}): boolean {
  return typed.trim().toLowerCase() === email.trim().toLowerCase();
}

/** 400: o e-mail digitado não é o da conta. */
export class EmailConfirmationMismatchError extends Error {
  override name = 'EmailConfirmationMismatchError';
}

/** 403: Admin e suporte saem por processo interno (RN17). */
export class AccountDeletionNotAllowedError extends Error {
  override name = 'AccountDeletionNotAllowedError';
}

/** 409: já há um pedido aberto (ou, numa rota congelada, a pessoa está nos 7 dias). */
export class AccountDeletionScheduledError extends Error {
  override name = 'AccountDeletionScheduledError';
  constructor(readonly accessEndsAt: Date) {
    super();
  }
}

/** 409: não há pedido para cancelar (já cancelado, ou concluído noutro aparelho). */
export class NoAccountDeletionError extends Error {
  override name = 'NoAccountDeletionError';
}

/** 409: o último Admin não é excluído (RN17). */
export class LastAdminError extends Error {
  override name = 'LastAdminError';
}

/** 422: quem a dona indicou não é membro ativo da assessoria dela (484(15)(B)). */
export class InvalidSuccessorError extends Error {
  override name = 'InvalidSuccessorError';
}

/** 404: a conta que o Admin quer excluir não existe ou já saiu (RN18). */
export class AccountDeletionUserNotFoundError extends Error {
  override name = 'AccountDeletionUserNotFoundError';
}
