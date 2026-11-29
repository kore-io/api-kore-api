import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';

const APP_ORIGIN = 'http://localhost:5173';
/** Fora do ALLOWED_ORIGINS, como a do Site Institucional. */
const OUTSIDE_ORIGIN = 'http://localhost:5175';

/** O preço público com CORS aberto, só nele (Preço e cotação RN07; decisão 377). */
describe('CORS do preço público (Preço e cotação RN07; decisão 377; API inteira)', () => {
  let app: INestApplication;
  let cookie: string;

  beforeAll(async () => {
    app = await createTestApp();
    cookie = (await signedInUser({ app, name: 'Ana' })).cookie;
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const preflight = ({ path, origin, method }: { path: string; origin: string; method: string }) =>
    http().options(path).set('Origin', origin).set('Access-Control-Request-Method', method);

  it('RN07 - uma origem fora das do app lê o preço sem credencial, com o mesmo cache', async () => {
    const response = await http().get('/v1/pricing').set('Origin', OUTSIDE_ORIGIN).expect(200);

    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('public, max-age=300');
    expect(response.headers.vary).toContain('Origin');
    expect(response.body).toMatchObject({ priceVersion: '2026-11' });
  });

  it('RN07 - o preflight do GET de fora: só o GET, sem credencial', async () => {
    const response = await preflight({
      path: '/v1/pricing',
      origin: OUTSIDE_ORIGIN,
      method: 'GET',
    }).expect(204);

    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['access-control-allow-methods']).toBe('GET');
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'RN07 - o preflight de um %s no preço, de fora, não recebe CORS',
    async (method) => {
      const response = await preflight({ path: '/v1/pricing', origin: OUTSIDE_ORIGIN, method });

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    },
  );

  it('RN07 - o app segue lendo o preço com credentials: include (a origem dele e a credencial)', async () => {
    const response = await http()
      .get('/v1/pricing')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookie)
      .expect(200);

    expect(response.headers['access-control-allow-origin']).toBe(APP_ORIGIN);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers.vary).toContain('Origin');
  });

  it('RN07 - a mesma origem de fora continua barrada nas rotas do app: leitura, preflight e escrita', async () => {
    const read = await http().get('/v1/me').set('Origin', OUTSIDE_ORIGIN).set('Cookie', cookie);
    const asked = await preflight({ path: '/v1/me', origin: OUTSIDE_ORIGIN, method: 'GET' });
    const write = await http()
      .post('/v1/auth/logout')
      .set('Origin', OUTSIDE_ORIGIN)
      .set('Cookie', cookie)
      .expect(403);

    for (const response of [read, asked, write]) {
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    }
    expect(write.body.error).toBe('ORIGIN_NOT_ALLOWED');
  });
});
