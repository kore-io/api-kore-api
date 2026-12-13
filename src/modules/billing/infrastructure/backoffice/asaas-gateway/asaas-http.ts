import { Logger } from '@nestjs/common';
import {
  GatewayRateLimitedError,
  GatewayRefusedError,
  GatewayUnavailableError,
} from '@/modules/billing/application/ports/payment-gateway.port';

/** Só o sandbox, até o estorno e a contestação entrarem (decisão 511(6)). */
export const ASAAS_SANDBOX_URL = 'https://api-sandbox.asaas.com';
/** O começo da chave do sandbox; a de produção começa por `$aact_prod_`. */
export const ASAAS_SANDBOX_KEY_PREFIX = '$aact_hmlg_';

const TIMEOUT_MS = 10_000;

export type AsaasFetch = (url: string, init: RequestInit) => Promise<Response>;

/** O Asaas entendeu e recusou o pedido (400, 404): repetir igual não resolve. */
export class AsaasRequestError extends GatewayRefusedError {
  constructor(
    readonly status: number,
    codes: string[],
  ) {
    super(
      codes,
      `O Asaas recusou o pedido (HTTP ${status}${codes.length ? `: ${codes.join(', ')}` : ''}).`,
    );
    this.name = 'AsaasRequestError';
  }
}

/**
 * As chamadas HTTP ao Asaas. O corpo do erro pode trazer CPF ou nome: só o
 * status e os códigos saem daqui, nunca a descrição, a chave ou o corpo.
 *
 * Só o 400 e o 404 são recusa certa. Rede, prazo e qualquer outro status viram
 * GatewayUnavailableError, e quem chama decide. O 429, e o 403 com
 * `Retry-After` (o bloqueio por excesso), viram GatewayRateLimitedError, que
 * para as rodadas (decisão 515(3)).
 *
 * O cliente nunca repete sozinho: o Asaas não tem chave de
 * idempotência, e o prazo esgotado não diz se a operação foi feita.
 */
export class AsaasHttp {
  private readonly logger = new Logger('AsaasHttp');

  constructor(private readonly options: { baseUrl: string; apiKey: string; fetch?: AsaasFetch }) {}

  get({ path, query = {} }: { path: string; query?: Record<string, string> }): Promise<unknown> {
    const search = new URLSearchParams(query).toString();
    return this.call({ method: 'GET', path: search ? `${path}?${search}` : path });
  }

  post({ path, body }: { path: string; body: Record<string, unknown> }): Promise<unknown> {
    return this.call({ method: 'POST', path, body });
  }

  delete({ path }: { path: string }): Promise<unknown> {
    return this.call({ method: 'DELETE', path });
  }

  private async call({
    method,
    path,
    body,
  }: {
    method: 'GET' | 'POST' | 'DELETE';
    path: string;
    body?: Record<string, unknown>;
  }): Promise<unknown> {
    const send = this.options.fetch ?? fetch;
    let status: number;
    let text: string;
    let blocked: boolean;
    try {
      const response = await send(`${this.options.baseUrl}${path}`, {
        method,
        headers: {
          access_token: this.options.apiKey,
          'user-agent': 'kore-api',
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        // O redirecionamento levaria a chave a outro endereço.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      blocked = status === 429 || (status === 403 && response.headers.has('retry-after'));
      text = await response.text();
    } catch (error) {
      this.logger.warn(`Sem resposta do Asaas em ${method} (${(error as Error).name}).`);
      throw new GatewayUnavailableError();
    }

    if (status >= 200 && status < 300) {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        this.logger.warn(`Resposta ilegível do Asaas em ${method} (HTTP ${status}).`);
        throw new GatewayUnavailableError();
      }
    }
    const codes = errorCodes(text);
    if (blocked) {
      this.logger.error(`A cota do Asaas acabou em ${method} (HTTP ${status}).`);
      throw new GatewayRateLimitedError();
    }
    if (status === 401 || status === 403) {
      // A chave, a permissão ou o IP: precisa de alguém, não de outra tentativa.
      this.logger.error(`O Asaas recusou o acesso (HTTP ${status}).`);
      throw new GatewayUnavailableError();
    }
    // Só o 400 e o 404 dizem que nada foi feito. Um 408, por exemplo, pode
    // chegar com a cobrança criada.
    if (status !== 400 && status !== 404) {
      this.logger.warn(`O Asaas não atendeu ${method} (HTTP ${status}).`);
      throw new GatewayUnavailableError();
    }
    throw new AsaasRequestError(status, codes);
  }
}

/** Os códigos de `errors[].code`, só se tiverem forma de código. */
function errorCodes(text: string): string[] {
  try {
    const { errors } = JSON.parse(text) as { errors?: { code?: unknown }[] };
    if (!Array.isArray(errors)) return [];
    return errors
      .map((error) => error?.code)
      .filter((code): code is string => typeof code === 'string' && /^[\w.-]{1,64}$/.test(code))
      .slice(0, 5);
  } catch {
    return [];
  }
}
