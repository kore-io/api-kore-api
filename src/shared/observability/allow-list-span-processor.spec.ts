import { SpanStatusCode } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { AllowListSpanProcessor } from './allow-list-span-processor';

const EMAIL = 'ana@kore.com.br';

async function exportSpan({
  build,
}: {
  build: (span: ReturnType<ReturnType<TracerProvider['getTracer']>['startSpan']>) => void;
}): Promise<ReadableSpan> {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [new AllowListSpanProcessor(new SimpleSpanProcessor({ exporter }))],
  });
  const span = provider.getTracer('test').startSpan('GET /v1/public/parties/:linkToken');
  build(span);
  span.end();
  await provider.forceFlush();
  const [exported] = exporter.getFinishedSpans();
  await provider.shutdown();
  return exported;
}

// O que o exportador lê do span (o objeto inteiro tem referências circulares).
function exportedData({ span }: { span: ReadableSpan }): string {
  const { name, attributes, events, links, status } = span;
  return JSON.stringify({ name, attributes, events, links, status });
}

describe('AllowListSpanProcessor', () => {
  it('dado um span com URL real, SQL e e-mail, quando exporta, então só saem os atributos da lista', async () => {
    const exported = await exportSpan({
      build: (span) =>
        span.setAttributes({
          'http.request.method': 'GET',
          'http.route': '/v1/public/parties/:linkToken',
          'http.response.status_code': 200,
          'url.full': `https://api.kore.com.br/v1/public/parties/token-secreto?email=${EMAIL}`,
          'db.query.text': `SELECT * FROM guests WHERE email = '${EMAIL}'`,
          'user_agent.original': 'Mozilla/5.0',
          'client.address': '200.1.2.3',
          'app.wedding_id': '0190f3a0-0000-7000-8000-000000000000',
        }),
    });

    expect(exported.attributes).toEqual({
      'http.request.method': 'GET',
      'http.route': '/v1/public/parties/:linkToken',
      'http.response.status_code': 200,
      'app.wedding_id': '0190f3a0-0000-7000-8000-000000000000',
    });
    expect(exported.name).toBe('GET /v1/public/parties/:linkToken');
  });

  it('Check-in RN06 - dado o span do lookup com o token do QR no corpo, no SQL e na exceção, quando exporta, então o token não sai', async () => {
    const TOKEN = 'Zm9vYmFyYmF6cXV4cXV1eA';
    const exported = await exportSpan({
      build: (span) => {
        span.setAttributes({
          'http.request.method': 'POST',
          'http.route': '/v1/weddings/:weddingId/check-in/lookup',
          'http.response.status_code': 404,
          'http.request.body': JSON.stringify({ token: TOKEN }),
          'db.query.text': `SELECT event_staff_party_by_token('w', '${TOKEN}')`,
        });
        span.addEvent('check_in.lookup', { token: TOKEN });
        span.recordException(new Error(`QR ${TOKEN} inválido`));
        span.setStatus({ code: SpanStatusCode.ERROR, message: `QR ${TOKEN} inválido` });
      },
    });

    expect(exportedData({ span: exported })).not.toContain(TOKEN);
    expect(exported.attributes['http.route']).toBe('/v1/weddings/:weddingId/check-in/lookup');
  });

  it('Publicar e pagar RN02 (B2-13) - dado o span do pagamento com o CPF de quem paga no SQL, na URL, no corpo e na exceção, quando exporta, então o CPF não sai', async () => {
    const CPF = '529.982.247-25';
    const CPF_DIGITS = '52998224725';
    const exported = await exportSpan({
      build: (span) => {
        span.setAttributes({
          'http.request.method': 'POST',
          'http.route': '/v1/weddings/:weddingId/payments',
          'http.response.status_code': 201,
          'url.full': `https://api.kore.com.br/v1/weddings/x/payments?taxId=${CPF}`,
          'http.request.body': JSON.stringify({ payer: { name: 'Ana', taxId: CPF } }),
          'db.query.text': `INSERT INTO gateway_customers (tax_id) VALUES ('${CPF_DIGITS}')`,
          'db.statement': `SELECT * FROM local_gateway.customers WHERE document = '${CPF_DIGITS}'`,
          'app.payer_tax_id': CPF,
        });
        span.addEvent('gateway.customer', { document: CPF_DIGITS });
        span.recordException(new Error(`customer ${CPF_DIGITS} already exists`));
        span.setStatus({ code: SpanStatusCode.ERROR, message: `CPF ${CPF} recusado` });
      },
    });

    const data = exportedData({ span: exported });
    expect(data).not.toContain(CPF);
    expect(data).not.toContain(CPF_DIGITS);
    expect(exported.attributes).toEqual({
      'http.request.method': 'POST',
      'http.route': '/v1/weddings/:weddingId/payments',
      'http.response.status_code': 201,
    });
  });

  it('dado um recordException com e-mail na mensagem, quando exporta, então o evento leva só o tipo do erro', async () => {
    const error = new TypeError(`Unique constraint failed: ${EMAIL}`);

    const exported = await exportSpan({ build: (span) => span.recordException(error) });

    expect(exported.events).toHaveLength(1);
    expect(exported.events[0].name).toBe('exception');
    expect(exported.events[0].attributes).toEqual({ 'exception.type': 'TypeError' });
    expect(exportedData({ span: exported })).not.toContain(EMAIL);
  });

  it('dado um evento com atributos pessoais, quando exporta, então o evento sai sem eles e com o nome fora da lista trocado', async () => {
    const exported = await exportSpan({
      build: (span) => span.addEvent('guest.loaded', { 'guest.email': EMAIL, 'http.route': '/x' }),
    });

    expect(exported.events[0].attributes).toEqual({});
    expect(exported.events[0].name).toBe('[redacted]');
    expect(exportedData({ span: exported })).not.toContain(EMAIL);
  });

  it('dado um evento com dado pessoal no nome, quando exporta, então o nome sai como [redacted]', async () => {
    const exported = await exportSpan({
      build: (span) => span.addEvent(`convite enviado a ${EMAIL}`),
    });

    expect(exported.events[0].name).toBe('[redacted]');
    expect(exportedData({ span: exported })).not.toContain(EMAIL);
  });

  it('dado um status de erro com mensagem, quando exporta, então mantém o código e descarta a mensagem', async () => {
    const exported = await exportSpan({
      build: (span) =>
        span.setStatus({ code: SpanStatusCode.ERROR, message: `falhou para ${EMAIL}` }),
    });

    expect(exported.status).toEqual({ code: SpanStatusCode.ERROR });
  });

  it('Chave Pix do casal RN16 - dado o span do pedido da chave com ela no SQL, na URL, no corpo e na exceção, quando exporta, então a chave, o titular e o copia e cola não saem', async () => {
    const KEY = 'ana.moreira@gmail.com';
    const HOLDER = 'Ana Beatriz Moreira';
    const COPY_PASTE = `00020126430014br.gov.bcb.pix0121${KEY}`;
    const exported = await exportSpan({
      build: (span) => {
        span.setAttributes({
          'http.request.method': 'POST',
          'http.route': '/v1/weddings/:weddingId/pix-key',
          'http.response.status_code': 201,
          'url.full': `https://api.kore.com.br/v1/weddings/x/pix-key?key=${KEY}`,
          'http.request.body': JSON.stringify({ key: KEY, holderName: HOLDER }),
          'db.query.text': `INSERT INTO pix_keys (holder_name) VALUES ('${HOLDER}')`,
          'app.pix_key': KEY,
        });
        span.addEvent('pix.code', { copyPaste: COPY_PASTE });
        span.recordException(new Error(`invalid key ${KEY}`));
        span.setStatus({ code: SpanStatusCode.ERROR, message: `${HOLDER}: ${KEY}` });
      },
    });

    expect(exported.attributes).toEqual({
      'http.request.method': 'POST',
      'http.route': '/v1/weddings/:weddingId/pix-key',
      'http.response.status_code': 201,
    });
    const data = exportedData({ span: exported });
    for (const value of [KEY, HOLDER, COPY_PASTE]) expect(data).not.toContain(value);
  });

  it('Presentes no site RN08 - o 429 do código Pix sai no span com a rota e o status, sem o IP', async () => {
    const IP = '198.51.100.7';
    const exported = await exportSpan({
      build: (span) =>
        span.setAttributes({
          'http.request.method': 'GET',
          'http.route': '/v1/sites/:slug/gifts/:giftId/pix-code',
          'http.response.status_code': 429,
          'client.address': IP,
          'network.peer.address': IP,
          'http.request.header.x_forwarded_for': IP,
        }),
    });

    expect(exported.attributes).toEqual({
      'http.request.method': 'GET',
      'http.route': '/v1/sites/:slug/gifts/:giftId/pix-code',
      'http.response.status_code': 429,
    });
    expect(exportedData({ span: exported })).not.toContain(IP);
  });
});
