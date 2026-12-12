import { localDate } from '@/shared/kernel/time/local-date';

// Decisão 253(1): os limites da troca do e-mail de acesso, num lugar só.
/** Tentativas por atendente (suporte) por dia de Brasília, contando as recusadas por CHECKS_FAILED. */
export const STAFF_DAILY_ATTEMPTS = 5;
/** Conferências erradas por casamento que travam a troca, na janela abaixo. */
export const WEDDING_FAILED_CHECKS_LIMIT = 3;
export const FAILED_CHECKS_WINDOW_MS = 24 * 60 * 60_000;
/** O Admin libera a trava uma vez por casamento nesta janela. */
export const UNLOCK_INTERVAL_MS = 24 * 60 * 60_000;
/** A 2ª troca no mesmo User nesta janela é só do Admin. */
export const REPEAT_CHANGE_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * A trava das conferências erradas (decisão 253(1)): com 3 na janela, até 24 h
 * depois da primeira delas; nula sem a trava.
 */
export function failedChecksLockedUntil({ failures }: { failures: Date[] }): Date | null {
  return failures.length >= WEDDING_FAILED_CHECKS_LIMIT
    ? new Date(failures[0].getTime() + FAILED_CHECKS_WINDOW_MS)
    : null;
}

/** Até quando a 2ª troca no mesmo User é só do Admin; nula fora dos 7 dias. */
export function repeatChangeAdminOnlyUntil({
  changedAt,
  now,
}: {
  changedAt: Date | null;
  now: Date;
}): Date | null {
  if (!changedAt) return null;
  const until = new Date(changedAt.getTime() + REPEAT_CHANGE_WINDOW_MS);
  return until > now ? until : null;
}

/**
 * Até quando o suporte não troca o e-mail desta pessoa, só o Admin: a 2ª troca
 * em 7 dias, ou o Cancelar de uma troca própria que ainda vale (Conta RN07;
 * decisão 484(11)). Vale a data mais distante.
 */
export function supportChangeAdminOnlyUntil({
  changedAt,
  cancelExpiresAt,
  now,
}: {
  changedAt: Date | null;
  cancelExpiresAt: Date | null;
  now: Date;
}): Date | null {
  const repeat = repeatChangeAdminOnlyUntil({ changedAt, now });
  const cancel = cancelExpiresAt && cancelExpiresAt > now ? cancelExpiresAt : null;
  if (!repeat || !cancel) return repeat ?? cancel;
  return repeat > cancel ? repeat : cancel;
}

const BRASILIA = 'America/Sao_Paulo';

/** O começo do dia de Brasília de `now` e o do dia seguinte (o `retryAt` do 429). */
export function brasiliaDay({ now }: { now: Date }): { start: Date; next: Date } {
  const today = localDate({ at: now, timezone: BRASILIA });
  // Brasília não tem horário de verão desde 2019: UTC−3 fixo.
  const start = new Date(`${today}T03:00:00Z`);
  return { start, next: new Date(start.getTime() + 24 * 60 * 60_000) };
}

/** Os 4 dígitos que o casal informou, comparados só como dígitos. */
export function normalizeLast4(value: string): string {
  return value.replace(/\D/g, '');
}
