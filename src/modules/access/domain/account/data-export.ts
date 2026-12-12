/** Exportar os dados da conta (Conta RN20 e RN21). */

/** O link do e-mail vale 24 horas (RN21; 475, A12). */
export const DATA_EXPORT_TTL_MS = 24 * 60 * 60_000;

/** O caminho da tela do link, no app; o token vai no fragmento (`#t=`), nunca na query. */
export const DATA_EXPORT_PATH = '/meus-dados';

/** O token não existe, ou é de outra conta (404 DATA_EXPORT_NOT_FOUND). */
export class DataExportNotFoundError extends Error {
  override name = 'DataExportNotFoundError';
}

/** O link venceu, ou um pedido mais novo o trocou (410 DATA_EXPORT_EXPIRED). */
export class DataExportExpiredError extends Error {
  override name = 'DataExportExpiredError';
}

/** Mais de 3 pedidos em 24 horas (429 TOO_MANY_DATA_EXPORTS). */
export class TooManyDataExportsError extends Error {
  override name = 'TooManyDataExportsError';
  constructor(readonly availableAt: Date) {
    super();
  }
}

/** Os caminhos das exportações que cada casamento já tem, para quem tem o papel (RN20). */
export function weddingExportPaths({ weddingId }: { weddingId: string }) {
  return [
    { kind: 'guests', path: `/v1/weddings/${weddingId}/guests/export` },
    { kind: 'declared_gifts', path: `/v1/weddings/${weddingId}/declared-gifts/export` },
    { kind: 'song_suggestions', path: `/v1/weddings/${weddingId}/song-suggestions/export` },
  ];
}
