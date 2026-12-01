import { INestApplication } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import request from 'supertest';
import { createTestApp } from '../support/harness/create-test-app';

const SITE_ORIGIN = process.env.SITE_URL ?? 'http://localhost:5174';
/** O byte nulo no meio, como chega num endereço. */
const NUL = 'ab%00cd';
const ADDRESS = new Set(['slug', 'code']);
/** Corpos que passam na validação, para a escrita no endereço chegar à leitura. */
const BODIES: Record<string, object> = {
  'post /v1/sites/{slug}/preview-session': { token: 'x' },
  'patch /v1/sites/{slug}/preview-session': { mode: 'visitor' },
  'post /v1/sites/{slug}/party-session': { token: 'x' },
  'put /v1/sites/{slug}/rsvp': {
    version: 1,
    signedByGuestId: '01890000-0000-7000-8000-000000000000',
    guests: [{ id: '01890000-0000-7000-8000-000000000000', status: 'confirmed' }],
  },
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Route {
  method: Method;
  path: string;
  params: string[];
}

/** Todas as rotas publicadas com parâmetro de caminho. */
const ROUTES: Route[] = Object.entries(
  (
    JSON.parse(readFileSync(resolve(__dirname, '../../../openapi.json'), 'utf8')) as {
      paths: Record<string, Record<string, unknown>>;
    }
  ).paths,
).flatMap(([path, operations]) => {
  const params = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  if (params.length === 0) return [];
  return Object.keys(operations).map((method) => ({ method: method as Method, path, params }));
});

let calls = 0;

/**
 * O caractere de controle no caminho (decisão 394): o endereço público (`:slug`
 * e `:code`) responde como o que não existe; o resto, 400 antes de qualquer
 * consulta. Nenhuma rota dá 500.
 */
describe('Caractere de controle no caminho (decisão 394; banco real)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  /** Um IP por pedido, para nenhum limite entrar na conta. */
  function call(method: Method, url: string) {
    calls += 1;
    return request(app.getHttpServer())
      [method](url)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', `198.18.${Math.floor(calls / 250)}.${(calls % 250) + 1}`);
  }
  const fill = (path: string, value: (param: string) => string) =>
    path.replace(/\{(\w+)\}/g, (_, param: string) => value(param));

  it('cobre rotas de endereço e as outras', () => {
    expect(
      ROUTES.filter((route) => route.params.some((p) => ADDRESS.has(p))).length,
    ).toBeGreaterThan(5);
    expect(
      ROUTES.filter((route) => route.params.every((p) => !ADDRESS.has(p))).length,
    ).toBeGreaterThan(50);
  });

  it('em todo outro parâmetro de caminho: 400 com o nome dele, sem sessão e antes do banco', async () => {
    const others = ROUTES.flatMap((route) =>
      route.params.filter((param) => !ADDRESS.has(param)).map((broken) => ({ ...route, broken })),
    );
    const wrong: string[] = [];
    for (const { method, path, broken } of others) {
      const url = fill(path, (param) =>
        param === broken ? NUL : ADDRESS.has(param) ? 'ana-e-marcos' : '0',
      );
      const response = await call(method, url);
      const errors = (response.body as { errors?: { path: string; code: string }[] }).errors;
      if (response.status !== 400 || errors?.[0]?.path !== broken || errors[0].code !== 'MATCHES')
        wrong.push(`${method} ${path} (${broken}): ${response.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('no :slug e no :code: a mesma resposta do endereço que não existe, nunca 500', async () => {
    const addressed = ROUTES.filter((route) => route.params.every((p) => ADDRESS.has(p)));
    for (const { method, path } of addressed) {
      const body = BODIES[`${method} ${path}`];
      // A escrita sem corpo válido pararia na validação, antes de ler o endereço.
      if (method !== 'get') expect([method, path, body]).toEqual([method, path, expect.anything()]);
      const ask = async (value: string) => {
        const response = await call(
          method,
          fill(path, () => value),
        ).send(body);
        return {
          route: `${method} ${path}`,
          status: response.status,
          body: response.body as object,
        };
      };
      const unknown = await ask('nao-existe-nunca');
      expect(unknown.status).toBeLessThan(500);
      for (const value of [NUL, 'ab%0Acd', 'ab_cd', 'a'.repeat(200)])
        expect(await ask(value)).toEqual(unknown);
    }
  });
});
