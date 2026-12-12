/** O pedido de exportar os dados, pela conexão do backoffice (função `request_data_export`). */
export interface DataExportStore {
  request(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<
    | { result: 'ok'; email: string }
    | { result: 'recent_access_change' | 'too_many' | 'scheduled'; availableAt: Date }
    | { result: 'not_found' }
  >;
  /** A conta e o aceite da pessoa que pede, para o nome do e-mail. */
  name(input: { userId: string }): Promise<string | null>;
  log(input: { userId: string; now: Date; ipHash: string | null }): Promise<void>;
}

export const DATA_EXPORT_STORE = Symbol('DataExportStore');
