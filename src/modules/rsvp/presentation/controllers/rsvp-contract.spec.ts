import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** O contrato publicado (openapi.json); o openapi:check garante que é o do código. */
describe('Confirmar presença: o contrato publicado', () => {
  const route = (
    JSON.parse(readFileSync(resolve(__dirname, '../../../../../openapi.json'), 'utf8')) as {
      paths: Record<string, Record<'get' | 'put', { responses: Record<string, unknown> }>>;
    }
  ).paths['/v1/sites/{slug}/rsvp'];

  it('Data de saída do ar RN07 e RN08 (decisão 399(1)(b)) - no expirado, a leitura é 410 e a gravação é 409', () => {
    expect(Object.keys(route.get.responses)).toContain('410');
    expect(Object.keys(route.put.responses)).not.toContain('410');
    expect(JSON.stringify(route.put.responses['409'])).toContain('SiteExpiredConflictErrorBody');
  });
});
