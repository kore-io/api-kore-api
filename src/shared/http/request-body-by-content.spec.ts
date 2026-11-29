import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Content = Record<string, { schema?: unknown }>;

/** Os nomes de schema citados, em qualquer nível. */
function refsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(refsOf);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === '$ref' ? [String(item)] : refsOf(item),
  );
}

describe('O corpo por tipo de conteúdo no openapi.json (Chave Pix do casal RN03)', () => {
  const document = JSON.parse(
    readFileSync(resolve(__dirname, '../../../openapi.json'), 'utf8'),
  ) as { paths: Record<string, Record<string, { requestBody?: { content?: Content } }>> };

  it('RN03 - a leitura do QR tem um schema por tipo: o arquivo no multipart, o copia e cola no JSON', () => {
    const body = document.paths['/v1/weddings/{weddingId}/pix-key/read-qr'].post.requestBody;

    expect(body?.content).toEqual({
      'multipart/form-data': { schema: { $ref: '#/components/schemas/ReadPixQrFileBody' } },
      'application/json': { schema: { $ref: '#/components/schemas/ReadPixQrBody' } },
    });
  });

  it('nenhuma rota com mais de um tipo de conteúdo cita o mesmo schema em dois deles, nem junta tipos num oneOf', () => {
    const repeated: string[] = [];
    for (const [path, item] of Object.entries(document.paths))
      for (const [method, operation] of Object.entries(item)) {
        const content = Object.values(operation.requestBody?.content ?? {});
        if (content.length < 2) continue;
        const refs = content.flatMap(({ schema }) => refsOf(schema));
        if (new Set(refs).size !== refs.length) repeated.push(`${method} ${path}`);
      }

    expect(repeated).toEqual([]);
    expect(JSON.stringify(document)).not.toContain('x-request-body-by-content');
  });
});
