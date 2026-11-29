import { applyDecorators, type Type } from '@nestjs/common';
import { ApiExtension, ApiExtraModels, getSchemaPath } from '@nestjs/swagger';
import type { OpenAPIObject } from '@nestjs/swagger';

const EXTENSION = 'x-request-body-by-content';

/**
 * Um corpo por tipo de conteúdo, cada um com o seu schema e nome: o
 * `@nestjs/swagger` repete o mesmo schema em todos os tipos da rota, e o gerador
 * do cliente criava o mesmo nome duas vezes. Não muda o que a rota aceita.
 */
export const ApiRequestBodyByContent = (content: Record<string, Type<unknown>>) =>
  applyDecorators(
    ApiExtraModels(...Object.values(content)),
    ApiExtension(
      EXTENSION,
      Object.fromEntries(
        Object.entries(content).map(([type, model]) => [type, getSchemaPath(model)]),
      ),
    ),
  );

type Operation = Record<string, unknown> & {
  requestBody?: { content?: Record<string, { schema?: unknown }> };
};

/** Troca o corpo das rotas marcadas, e a marca não fica no documento publicado. */
export function addRequestBodiesByContent(document: OpenAPIObject): OpenAPIObject {
  for (const item of Object.values(document.paths))
    for (const operation of Object.values(item as Record<string, Operation>)) {
      const marked = operation[EXTENSION] as Record<string, string> | undefined;
      if (!marked || !operation.requestBody) continue;
      operation.requestBody.content = Object.fromEntries(
        Object.entries(marked).map(([type, $ref]) => [type, { schema: { $ref } }]),
      );
      delete operation[EXTENSION];
    }
  return document;
}
