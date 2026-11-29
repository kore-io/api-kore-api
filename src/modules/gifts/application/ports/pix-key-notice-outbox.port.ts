/** Uma linha da caixa de saída dos avisos da chave (decisão 389). */
export interface PixKeyNoticeRow {
  id: string;
  createdAt: Date;
  weddingId: string;
  recipientUserId: string;
  kind: string;
  /** O e-mail em JSON, cifrado com o casamento no contexto. */
  messageEncrypted: string;
}

/** Avisa o worker de que há o que enviar; se falhar, a rotina de 1 minuto alcança. */
export interface PixKeyNoticeSignal {
  send(input: { weddingId: string }): Promise<void>;
}

export const PIX_KEY_NOTICE_SIGNAL = Symbol('PixKeyNoticeSignal');

/** A caixa de saída vista pelo worker (conexão do backoffice). */
export interface PixKeyNoticeOutbox {
  /**
   * Toma para si, de uma vez, os avisos que esperam: os nunca entregues à fila
   * e os entregues antes de `staleBefore` sem notícia do envio.
   */
  claim(input: {
    now: Date;
    staleBefore: Date;
    weddingId?: string;
  }): Promise<{ id: string; weddingId: string; messageEncrypted: string }[]>;
  /** Volta a esperar a próxima rodada. */
  release(input: { id: string }): Promise<void>;
  /** O envio foi aceito: a mensagem é apagada. */
  markSent(input: { id: string; now: Date }): Promise<void>;
  /**
   * Um alerta por casamento para os avisos que esperam desde antes de
   * `createdBefore` e ainda não entraram num alerta. Devolve quantos casamentos.
   */
  alertStuck(input: { now: Date; createdBefore: Date; weddingId?: string }): Promise<number>;
}

export const PIX_KEY_NOTICE_OUTBOX = Symbol('PixKeyNoticeOutbox');
