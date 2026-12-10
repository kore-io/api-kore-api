import { addRequestBodiesByContent } from './request-body-by-content';
import { addWeddingWriteErrors } from './wedding-write-errors';
import { HttpAdapterHost } from '@nestjs/core';
import { NoStoreGoneFilter } from './no-store-gone.filter';
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import type { CorsOptionsDelegate } from '@nestjs/common/interfaces/external/cors-options.interface';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { OPENAPI_CONSTANT_SCHEMAS } from '@/cli/openapi-export/openapi-constants';
import { isOpenCorsRead, originsFor } from './origin-policy';
import { SiteRouteRegistry } from './site-routes.registry';
import { normalizeClientIp } from './normalize-client-ip';
import { validationExceptionFactory } from './validation-errors';

export const API_DOCS_PATH = 'docs';

/**
 * Comportamento HTTP global, aplicado igual no main e nos testes e2e, para o
 * teste exercitar a mesma pilha que roda em produção.
 */
export function configureApp({
  app,
  enableDocs,
  allowedOrigins,
  siteOrigin,
  trustProxyHops,
}: {
  app: INestApplication;
  enableDocs: boolean;
  allowedOrigins: readonly string[];
  /** A origem do site do casal (SITE_URL); nula onde não há site (testes, OpenAPI). */
  siteOrigin: string | null;
  trustProxyHops: number;
}): INestApplication {
  // Atrás de proxy (Railway), o IP do cliente vem no X-Forwarded-For; só os
  // saltos confiáveis contam, para o cliente não forjar o IP do rate limit.
  if (trustProxyHops > 0) {
    (app as NestExpressApplication).set('trust proxy', trustProxyHops);
  }
  app.use(normalizeClientIp);

  // Sem a marca da pilha e sem o navegador adivinhar o tipo do conteúdo
  // (decisão 306(3)). HSTS e os demais cabeçalhos ficam no proxy.
  (app as NestExpressApplication).disable('x-powered-by');
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  // 410 e 423 do site fora do ar com Cache-Control: no-store (Data de saída do ar RN08).
  app.useGlobalFilters(new NoStoreGoneFilter(app.get(HttpAdapterHost).httpAdapter));

  // Rotas de produto sob /v1; rotas de infraestrutura (ex.: /health) usam
  // VERSION_NEUTRAL e ficam fora do prefixo (decisão 97).
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  // Campo inesperado é 400, no formato nativo do NestJS (decisões 97 e 99),
  // com errors[{ path, code, params }] ao lado para o app montar o texto (190).
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
      // O Nest tira o target do erro por padrão, e os params saem dos
      // metadados da classe dele; o valor enviado fica fora (dado pessoal).
      validationError: { target: true, value: false },
    }),
  );

  // O app e o site chamam a API de outra origem com cookies: CORS por rota,
  // com a mesma regra do OriginGuard (Site público RN07; decisão 207, item 4).
  // Nas rotas do app, só as origens da lista; nas @SiteRoute(), também a do
  // site. O CORS roda antes do roteamento (o preflight não chega a rota), então
  // o caminho é conferido no registro montado dos metadados. O
  // Content-Disposition fica legível, para o nome do arquivo da exportação
  // (decisão 212(4)).
  const siteRoutes = optionalProvider(app, SiteRouteRegistry);
  // O preço público tem duas respostas de CORS e é guardado em cache: o cache
  // precisa separar por origem, também quando a resposta é '*'.
  app.use((request: Request, response: Response, next: NextFunction) => {
    if (isOpenCorsRead(request)) response.vary('Origin');
    next();
  });
  const corsByRoute: CorsOptionsDelegate<Request> = (request, callback) => {
    const origin = request.headers.origin;
    const route = {
      path: request.path,
      // No preflight, o método da requisição que vem depois.
      method:
        request.method === 'OPTIONS'
          ? String(request.headers['access-control-request-method'] ?? '')
          : request.method,
    };
    const openRead = isOpenCorsRead(route);
    // O preço público (decisão 377): fora das origens do app, '*' sem credencial.
    // O app o lê com credentials: 'include', que o navegador recusa com '*'.
    if (openRead && !(origin !== undefined && allowedOrigins.includes(origin))) {
      callback(null, { origin: '*', credentials: false, methods: ['GET'] });
      return;
    }
    const allowed = originsFor({
      isSiteRoute: siteRoutes?.isSiteRoute(route) ?? false,
      appOrigins: allowedOrigins,
      siteOrigin,
    });
    callback(null, {
      origin: origin !== undefined && allowed.includes(origin) ? origin : false,
      credentials: true,
      // E o ETag, para o placar do Check-in pedir só o que mudou.
      exposedHeaders: ['Content-Disposition', 'ETag'],
    });
  };
  app.enableCors(corsByRoute);

  // O cookie de sessão (HttpOnly) é lido pelo SessionGuard.
  app.use(cookieParser());

  app.enableShutdownHooks();

  if (enableDocs) {
    SwaggerModule.setup(API_DOCS_PATH, app, buildOpenApiDocument({ app }));
  }

  return app;
}

/** O documento OpenAPI gerado do código (ADR do Swagger), servido em /docs e exportado. */
export function buildOpenApiDocument({ app }: { app: INestApplication }): OpenAPIObject {
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('Kore API').setVersion('1').build(),
  );
  // Constantes do domínio sem rota (ex.: os títulos do modelo de planilha).
  document.components = {
    ...document.components,
    schemas: { ...document.components?.schemas, ...OPENAPI_CONSTANT_SCHEMAS },
  };
  // Casamento bloqueado RN02: o 403 e o 409 do guard em toda escrita do casamento.
  return addRequestBodiesByContent(addWeddingWriteErrors(document));
}

/** O provider, quando o módulo dele está no app (o teste do configureApp não tem). */
function optionalProvider<T>(app: INestApplication, type: new (...args: never[]) => T): T | null {
  try {
    return app.get(type, { strict: false });
  } catch {
    return null;
  }
}
