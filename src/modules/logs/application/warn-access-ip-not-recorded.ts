import { Logger } from '@nestjs/common';

const logger = new Logger('AccessIpLog');

/**
 * Sem IP válido, a linha do access_ip_log não é gravada, mas fica o aviso, para
 * um proxy mal configurado não parar o registro em silêncio (decisão 453). Só a
 * rota e o motivo: nem o IP recebido, nem quem pediu.
 */
export function warnAccessIpNotRecorded({ route }: { route: string }): void {
  logger.warn(`access_ip_log não gravado em ${route}: sem IP válido.`);
}
