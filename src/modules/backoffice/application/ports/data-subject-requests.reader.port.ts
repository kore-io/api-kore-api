import type {
  DataSubjectCursor,
  DataSubjectState,
} from '@/modules/backoffice/domain/data-subject-request';

export interface DataSubjectRequestHold {
  kind: string;
  until: Date | null;
}

export interface DataSubjectRequestRow {
  id: string;
  userId: string;
  /** Nulos depois da lápide. */
  name: string | null;
  email: string | null;
  origin: 'self' | 'admin';
  requestedAt: Date;
  /** AAAA-MM-DD em que o pedido chegou, se o Admin informou. */
  receivedAt: string | null;
  /** AAAA-MM-DD: o fim do prazo de resposta de 15 dias. */
  respondBy: string | null;
  answeredAt: Date | null;
  state: DataSubjectState;
  /** AAAA-MM-DD do fim do acesso; o contrato o devolve como 00:00 de Brasília. */
  accessEndsOn: string;
  holds: DataSubjectRequestHold[];
}

/** A fila de pedidos de exclusão do titular, só para o Admin (Conta RN19). */
export interface DataSubjectRequestsReader {
  list(input: {
    state: DataSubjectState | null;
    cursor: DataSubjectCursor | null;
    limit: number;
    now: Date;
  }): Promise<{ rows: DataSubjectRequestRow[]; next: DataSubjectCursor | null }>;
}

export const DATA_SUBJECT_REQUESTS_READER = Symbol('DataSubjectRequestsReader');
