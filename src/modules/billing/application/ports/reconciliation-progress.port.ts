/**
 * Onde a rodada diária parou (decisão 515(3)). Perder este estado é seguro: a
 * rodada seguinte começa do início, e só os pagos antigos do dia perdido
 * esperam o mês seguinte.
 */
export interface ReconciliationProgressState {
  /** O último dia cuja rodada terminou, AAAA-MM-DD. */
  completedDay: string;
  /** O último pagamento conferido pela rodada que não terminou. */
  afterId: string | null;
}

export interface ReconciliationProgress {
  load(): Promise<ReconciliationProgressState | null>;
  save(state: ReconciliationProgressState): Promise<void>;
}

export const RECONCILIATION_PROGRESS = Symbol('ReconciliationProgress');
