/** A fila de pedidos do titular no Backoffice (Conta RN19; decisão 471(8)). */

/** "Em 7 dias", "acesso encerrado, aguardando trava" e "concluído". */
export const DATA_SUBJECT_STATES = ['cooling_off', 'waiting_hold', 'completed'] as const;
export type DataSubjectState = (typeof DATA_SUBJECT_STATES)[number];

/** O estado do pedido na fila a partir do estado dele; o cancelado não entra. */
export function dataSubjectState({ status }: { status: string }): DataSubjectState | null {
  switch (status) {
    case 'scheduled':
      return 'cooling_off';
    case 'waiting_lock':
      return 'waiting_hold';
    case 'completed':
      return 'completed';
    default:
      return null;
  }
}

/** O cursor da página: o instante do pedido e o id, do mais novo ao mais antigo. */
export interface DataSubjectCursor {
  requestedAt: Date;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const encodeDataSubjectCursor = ({ requestedAt, id }: DataSubjectCursor): string =>
  Buffer.from(`${requestedAt.toISOString()}|${id}`).toString('base64url');

/** Nulo quando o cursor não é um que a API devolveu. */
export function decodeDataSubjectCursor({ cursor }: { cursor: string }): DataSubjectCursor | null {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const requestedAt = new Date(at ?? '');
  if (Number.isNaN(requestedAt.getTime()) || !UUID.test(id ?? '')) return null;
  return { requestedAt, id: id };
}

/** O dia AAAA-MM-DD de hoje em Brasília, para validar `receivedAt` (não futuro). */
export function brasiliaToday({ now }: { now: Date }): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
