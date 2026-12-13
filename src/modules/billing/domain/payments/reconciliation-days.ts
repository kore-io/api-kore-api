const DAY_MS = 24 * 60 * 60_000;

/**
 * Os dias do mês cujos pagos antigos a rodada confere (decisão 515(2)): hoje e
 * os dias sem rodada completa desde a última. O dia do pagamento vai de 1 a 28,
 * para existir em todo mês; nos dias 29 a 31 não há nenhum.
 */
export function reconciliationMonthDays({
  completedDay,
  today,
}: {
  completedDay: string | null;
  today: string;
}): number[] {
  const end = Date.parse(`${today}T00:00:00Z`);
  const next = completedDay ? Date.parse(`${completedDay}T00:00:00Z`) + DAY_MS : end;
  // 31 dias seguidos já passam por todos os dias do mês.
  let at = Math.max(Math.min(next, end), end - 30 * DAY_MS);
  const days = new Set<number>();
  for (; at <= end; at += DAY_MS) days.add(new Date(at).getUTCDate());
  return [...days].filter((day) => day <= 28).sort((a, b) => a - b);
}

/** A véspera de um dia AAAA-MM-DD. */
export function previousDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}
