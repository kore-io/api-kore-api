import { Injectable } from '@nestjs/common';

/** Um item que outro contexto põe na Lixeira (Lixeira RN01 e RN08; Lista de presentes RN07). */
export interface TrashSourceRow {
  type: 'gift';
  id: string;
  name: string;
  /** O presente encerrado volta para os Encerrados. */
  closed: boolean;
  deletedAt: Date;
}

export type TrashSourceRestore =
  | { result: 'restored'; name: string; closed: boolean }
  | { result: 'not_found' }
  /** A lista dele está cheia (409 GIFT_LIMIT_REACHED). */
  | { result: 'limit_reached' };

/** A fonte de itens da Lixeira, na transação da requisição. */
export interface TrashSource {
  readonly type: TrashSourceRow['type'];
  list(input: { weddingId: string }): Promise<TrashSourceRow[]>;
  /** Confere a permissão, restaura como estava e grava o log. */
  restore(input: {
    userId: string;
    weddingId: string;
    id: string;
    ip: string | null;
    now: Date;
  }): Promise<TrashSourceRestore>;
}

/** O que o expurgo apaga além da lista: o que está na Lixeira e as mesas removidas. */
export type TrashPurgeType = TrashSourceRow['type'] | 'seatingTable';

/** O expurgo da fonte, no worker: apaga o que passou do prazo, fora dos bloqueados. */
export interface TrashPurgeSource {
  readonly type: TrashPurgeType;
  purgeDue(input: { now: Date }): Promise<number>;
}

/**
 * Quem põe itens na Lixeira se registra aqui na subida: a Lixeira não importa o
 * contexto que implementa a fonte (Lista de presentes RN07).
 */
@Injectable()
export class TrashSources {
  private readonly sources = new Map<TrashSourceRow['type'], TrashSource>();
  private readonly purges = new Map<TrashPurgeType, TrashPurgeSource>();

  register({ source }: { source: TrashSource }): void {
    this.sources.set(source.type, source);
  }

  registerPurge({ source }: { source: TrashPurgeSource }): void {
    this.purges.set(source.type, source);
  }

  all(): TrashSource[] {
    return [...this.sources.values()];
  }

  of({ type }: { type: TrashSourceRow['type'] }): TrashSource | null {
    return this.sources.get(type) ?? null;
  }

  allPurges(): TrashPurgeSource[] {
    return [...this.purges.values()];
  }
}
