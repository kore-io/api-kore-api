import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { context, trace, TraceFlags } from '@opentelemetry/api';
import type { IncomingMessage } from 'node:http';
import pino from 'pino';
import { Writable } from 'node:stream';
import { REDACTED_PATHS, serializeRequest, traceMixin } from './logger.options';

describe('serializeRequest', () => {
  it('dado um pedido com token na URL, query e cabeçalhos, quando serializa, então só sai o método e o molde da rota', () => {
    const request = {
      method: 'GET',
      url: '/v1/public/parties/token-secreto?email=ana@kore.com.br',
      headers: { cookie: 'session=abc', authorization: 'Bearer x' },
      baseUrl: '',
      route: { path: '/v1/public/parties/:linkToken' },
    } as unknown as IncomingMessage;

    expect(serializeRequest(request)).toEqual({
      method: 'GET',
      route: '/v1/public/parties/:linkToken',
    });
  });

  it('dado um pedido sem rota casada, quando serializa, então não expõe a URL', () => {
    const request = { method: 'GET', url: '/qualquer/coisa?x=1' } as IncomingMessage;

    expect(serializeRequest(request)).toEqual({ method: 'GET', route: '(unmatched)' });
  });

  it('decisão 285 - dado o pedido embrulhado pelo pino-http ({ raw }), quando serializa, então lê a rota do pedido cru', () => {
    const raw = {
      method: 'GET',
      url: '/v1/sites/ana-e-marcos',
      baseUrl: '',
      route: { path: '/v1/sites/:slug' },
    } as unknown as IncomingMessage;

    expect(serializeRequest({ raw })).toEqual({ method: 'GET', route: '/v1/sites/:slug' });
  });

  it('decisão 285 - dado uma rota registrada por expressão regular, quando serializa, então sai (unmatched) sem quebrar', () => {
    const request = {
      method: 'GET',
      url: '/v1/x',
      baseUrl: '',
      route: { path: /^\/v1\/x$/ },
    } as unknown as IncomingMessage;

    expect(serializeRequest(request)).toEqual({ method: 'GET', route: '(unmatched)' });
  });

  it('decisão 285 - dado o 404 que caiu no curinga do Nest, quando serializa, então sai (unmatched)', () => {
    const request = {
      method: 'GET',
      url: '/v1/nada',
      baseUrl: '',
      route: { path: '/v1{/*splat}' },
    } as unknown as IncomingMessage;

    expect(serializeRequest(request)).toEqual({ method: 'GET', route: '(unmatched)' });
  });
});

describe('Check-in RN06 - o token do QR fora do log', () => {
  const TOKEN = 'Zm9vYmFyYmF6cXV4cXV1eA';

  it('do lookup sai só o método e o molde da rota, sem o corpo', () => {
    const request = {
      method: 'POST',
      url: '/v1/weddings/w/check-in/lookup',
      body: { token: TOKEN },
      baseUrl: '',
      route: { path: '/v1/weddings/:weddingId/check-in/lookup' },
    } as unknown as IncomingMessage;

    expect(serializeRequest(request)).toEqual({
      method: 'POST',
      route: '/v1/weddings/:weddingId/check-in/lookup',
    });
  });

  it('se o corpo do lookup for logado, o token sai como [Redacted]', () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });

    pino({ redact: { paths: REDACTED_PATHS } }, stream).info({ body: { token: TOKEN } }, 'x');

    expect(lines.join('')).not.toContain(TOKEN);
    expect(lines.join('')).toContain('[Redacted]');
  });
});

describe('traceMixin', () => {
  const contextManager = new AsyncLocalStorageContextManager().enable();

  beforeAll(() => {
    context.setGlobalContextManager(contextManager);
  });

  afterAll(() => {
    context.disable();
  });

  it('dado um span ativo, quando loga, então o log leva o traceId', () => {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    const span = trace.wrapSpanContext({
      traceId,
      spanId: 'b7ad6b7169203331',
      traceFlags: TraceFlags.SAMPLED,
    });

    const result = context.with(trace.setSpan(context.active(), span), traceMixin);

    expect(result).toEqual({ traceId });
  });

  it('dado nenhum span ativo, quando loga, então não inventa traceId', () => {
    expect(traceMixin()).toEqual({});
  });
});

describe('REDACTED_PATHS', () => {
  it('dado um objeto com dado pessoal até 5 níveis de profundidade no log, quando loga, então o valor sai como [Redacted]', () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logger = pino({ redact: { paths: REDACTED_PATHS } }, stream);

    logger.info(
      {
        cpf: '123',
        guest: { email: 'ana@kore.com.br', phone: '+5511999999999' },
        wedding: { couple: { partner: { contact: { email: 'bia@kore.com.br' } } } },
      },
      'x',
    );

    const output = lines.join('');
    expect(output).not.toContain('ana@kore.com.br');
    expect(output).not.toContain('+5511999999999');
    expect(output).not.toContain('"cpf":"123"');
    expect(output).not.toContain('bia@kore.com.br');
    expect(output).toContain('[Redacted]');
  });

  it('Publicar e pagar RN02 - o corpo do pagamento (payer.taxId e cardToken) sai como [Redacted]', () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logger = pino({ redact: { paths: REDACTED_PATHS } }, stream);

    logger.info(
      {
        body: {
          payer: { name: 'Ana Beatriz Moreira', taxId: '529.982.247-25' },
          cardToken: 'tok_local_4242',
        },
      },
      'x',
    );

    const output = lines.join('');
    expect(output).not.toContain('529.982.247-25');
    expect(output).not.toContain('52998224725');
    expect(output).not.toContain('tok_local_4242');
    expect(output).not.toContain('Ana Beatriz');
  });

  it('Chave Pix do casal RN16 - a chave, o copia e cola e o titular saem como [Redacted]', () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logger = pino({ redact: { paths: REDACTED_PATHS } }, stream);

    // O corpo da prévia e o da resposta da leitura do QR.
    logger.info(
      { body: { key: 'ana@kore.com.br', copyPaste: '00020126br', holderName: 'Ana Moreira' } },
      'x',
    );

    const output = lines.join('');
    for (const secret of ['ana@kore.com.br', '00020126br', 'Ana Moreira'])
      expect(output).not.toContain(secret);
  });
});
