import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { validationError } from './validation-errors';

/**
 * O endereço público (`:slug` e `:code`) não passa por aqui: quem o lê confere o
 * formato antes do banco, e o que está fora dele responde 404 como o endereço que
 * não existe, sem diferença para quem enumera (decisão 394).
 */
const ADDRESS_PARAMS: ReadonlySet<string> = new Set(['slug', 'code']);
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * Qualquer outro parâmetro de caminho com caractere de controle é 400, uma vez
 * para todas as rotas (decisão 394): o Postgres recusa o byte nulo num texto, e
 * a rota responderia 500.
 */
@Injectable()
export class PathParamsGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { params } = context.switchToHttp().getRequest<Request>();
    const refused = Object.entries(params ?? {}).filter(
      ([name, value]) => !ADDRESS_PARAMS.has(name) && CONTROL_CHARACTER.test(String(value)),
    );
    if (refused.length > 0)
      throw validationError({
        errors: refused.map(([path]) => ({ path, code: 'MATCHES', params: {} })),
      });
    return true;
  }
}
