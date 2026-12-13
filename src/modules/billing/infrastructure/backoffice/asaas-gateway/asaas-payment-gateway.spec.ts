import { Logger } from '@nestjs/common';
import {
  GatewayRateLimitedError,
  GatewayUnavailableError,
  PixCodeUnavailableError,
} from '@/modules/billing/application/ports/payment-gateway.port';
import { FakeAsaas, FakeChargeLock } from '../../../../../../test/e2e/support/harness/fake-asaas';
import type { AsaasFetch } from './asaas-http';
import { AsaasPaymentGateway } from './asaas-payment-gateway';

const apiKey = '$aact_hmlg_chave-de-teste';
const pix = {
  customerId: 'cus_1',
  externalReference: 'pay-1',
  amountCents: 28_990,
  dueAt: new Date('2026-12-15T01:30:00Z'),
  description: 'Kore: publicação do site',
};

function build({ fetch }: { fetch?: AsaasFetch } = {}) {
  const asaas = new FakeAsaas();
  const chargeLock = new FakeChargeLock();
  const gateway = new AsaasPaymentGateway({
    appEnv: 'homolog',
    apiKey,
    webhookSecret: 'segredo',
    chargeLock,
    fetch: fetch ?? asaas.fetch,
  });
  return { asaas, chargeLock, gateway };
}

const posts = (asaas: FakeAsaas) =>
  asaas.calls.filter(({ method, path }) => method === 'POST' && path === '/v3/payments').length;

describe('AsaasPaymentGateway (Publicar e pagar RN14; decisão 511)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ['warn', 'error'] as const)
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(['local', 'test', 'production'] as const)(
    '511(6) - com APP_ENV %s, não sobe',
    (appEnv) => {
      const { chargeLock } = build();
      expect(
        () => new AsaasPaymentGateway({ appEnv, apiKey, webhookSecret: 's', chargeLock }),
      ).toThrow(/decisão 511\(6\)/);
    },
  );

  it('511(6) - com a chave de produção, não sobe nem mostra a chave', () => {
    const { chargeLock } = build();
    const create = () =>
      new AsaasPaymentGateway({
        appEnv: 'homolog',
        apiKey: '$aact_prod_segredo',
        webhookSecret: 's',
        chargeLock,
      });
    expect(create).toThrow(/não é do sandbox/);
    expect(create).not.toThrow(/segredo/);
  });

  it('D23 - o cliente vai só com nome e CPF, sem os avisos pagos do Asaas, para o sandbox', async () => {
    const { asaas, gateway } = build();
    const urls: string[] = [];
    const { gateway: spied } = build({
      fetch: (url, init) => {
        urls.push(url);
        return asaas.fetch(url, init);
      },
    });
    expect(await spied.createCustomer({ name: 'Ana', taxId: '529.982.247-25' })).toEqual({
      customerId: 'cus_1',
    });
    expect(asaas.customers).toEqual([
      { name: 'Ana', cpfCnpj: '52998224725', notificationDisabled: true },
    ]);
    expect(urls).toEqual(['https://api-sandbox.asaas.com/v3/customers']);
    expect(asaas.calls[0].headers).toMatchObject({
      access_token: apiKey,
      'user-agent': 'kore-api',
    });
    expect(gateway.name).toBe('asaas');
  });

  describe('cobrar no Pix (RN03)', () => {
    it('cria em reais, com o vencimento no dia de Brasília, e devolve o copia e cola e as 24 h', async () => {
      const { asaas, gateway, chargeLock } = build();
      const result = await gateway.chargePix(pix);
      expect(asaas.payments).toHaveLength(1);
      expect(asaas.payments[0]).toMatchObject({
        value: 289.9,
        billingType: 'PIX',
        // 01h30 em UTC ainda é dia 14 em Brasília.
        dueDate: '2026-12-14',
        externalReference: 'pay-1',
      });
      expect(result).toMatchObject({
        gatewayPaymentId: asaas.payments[0].id,
        outcome: 'pending',
        pixCopyPaste: `pix-${asaas.payments[0].id}`,
        dueAt: pix.dueAt,
      });
      // Criada, a trava vence sozinha: o id ainda nem foi gravado.
      expect(chargeLock.held.size).toBe(1);
    });

    it('o código que vence antes das 24 h (conta sem chave Pix) encurta o prazo', async () => {
      const { asaas, gateway } = build();
      asaas.expirationDate = '2026-12-13 23:59:59';
      expect((await gateway.chargePix(pix)).dueAt).toEqual(new Date('2026-12-14T02:59:59Z'));
    });

    it('a mesma referência de novo: a mesma cobrança, sem criar outra', async () => {
      const { asaas, gateway, chargeLock } = build();
      const first = await gateway.chargePix(pix);
      chargeLock.held.clear();
      expect(await gateway.chargePix(pix)).toEqual(first);
      expect(posts(asaas)).toBe(1);
      // Achou a existente: não há o que esperar.
      expect(chargeLock.held.size).toBe(0);
    });

    it('criada, com o copia e cola em falha e a busca atrasada: repetir não cria a segunda', async () => {
      const { asaas, gateway } = build();
      asaas.listingLags = true;
      asaas.failNext = { path: '/pixQrCode', status: 500 };
      const error = await gateway.chargePix(pix).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(PixCodeUnavailableError);
      expect((error as PixCodeUnavailableError).charge).toEqual({
        gatewayPaymentId: asaas.payments[0].id,
        dueAt: pix.dueAt,
      });
      await expect(gateway.chargePix(pix)).rejects.toThrow(GatewayUnavailableError);
      expect(posts(asaas)).toBe(1);
    });

    it('dois pedidos juntos: um cria, o outro recebe gateway fora do ar', async () => {
      const { asaas, gateway } = build();
      const results = await Promise.allSettled([gateway.chargePix(pix), gateway.chargePix(pix)]);
      expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(posts(asaas)).toBe(1);
    });

    it('criação sem resposta: não repete, segura a trava e, vencida ela, acha a que existe', async () => {
      const { asaas, gateway, chargeLock } = build();
      asaas.timeoutAfter = 'POST /v3/payments';
      await expect(gateway.chargePix(pix)).rejects.toThrow(GatewayUnavailableError);
      await expect(gateway.chargePix(pix)).rejects.toThrow(GatewayUnavailableError);
      expect(posts(asaas)).toBe(1);
      chargeLock.held.clear();
      expect((await gateway.chargePix(pix)).gatewayPaymentId).toBe(asaas.payments[0].id);
      expect(posts(asaas)).toBe(1);
    });

    it.each([408, 409, 500])(
      'HTTP %s na criação não é recusa certa: segura a trava e não cria a segunda',
      async (status) => {
        const { asaas } = build();
        const { gateway, chargeLock } = build({
          fetch: async (url, init) => {
            const response = await asaas.fetch(url, init);
            return init.method === 'POST' ? new Response('{}', { status }) : response;
          },
        });
        await expect(gateway.chargePix(pix)).rejects.toThrow(GatewayUnavailableError);
        expect(chargeLock.held.size).toBe(1);
        await expect(gateway.chargePix(pix)).rejects.toThrow(GatewayUnavailableError);
        expect(posts(asaas)).toBe(1);
      },
    );

    it('o pedido recusado pelo Asaas solta a trava, e o erro só leva o código', async () => {
      const { gateway, chargeLock } = build({
        fetch: (_url, init) =>
          Promise.resolve(
            init.method === 'GET'
              ? Response.json({ hasMore: false, data: [] })
              : Response.json(
                  { errors: [{ code: 'invalid_value', description: 'CPF 52998224725' }] },
                  { status: 400 },
                ),
          ),
      });
      await expect(gateway.chargePix(pix)).rejects.toThrow(
        'O Asaas recusou o pedido (HTTP 400: invalid_value).',
      );
      expect(chargeLock.held.size).toBe(0);
    });
  });

  describe('consultar (RN09 e RN12; decisões 511(3) e 513)', () => {
    const done = (value: number) => [{ status: 'DONE', value }];
    it.each([
      ['PENDING', {}, 'pending'],
      ['PENDING', { deleted: true }, 'canceled'],
      ['OVERDUE', {}, 'overdue'],
      ['OVERDUE', { deleted: true }, 'canceled'],
      ['RECEIVED', {}, 'confirmed'],
      ['RECEIVED', { deleted: true }, 'confirmed'],
      ['RECEIVED', { refunds: [{ status: 'CANCELLED', value: 337.1 }] }, 'confirmed'],
      ['RECEIVED', { refunds: [{ status: 'PENDING', value: 337.1 }] }, 'unknown'],
      ['RECEIVED', { refunds: done(100) }, 'unknown'],
      ['RECEIVED', { billingType: 'CREDIT_CARD' }, 'unknown'],
      ['RECEIVED', { installment: 'i1' }, 'unknown'],
      ['CONFIRMED', {}, 'under_review'],
      ['AWAITING_RISK_ANALYSIS', {}, 'under_review'],
      ['REFUNDED', { refunds: done(337.1) }, 'refunded'],
      ['REFUNDED', { refunds: done(337) }, 'unknown'],
      ['REFUNDED', { refunds: [{ status: 'PENDING', value: 337.1 }] }, 'unknown'],
      ['REFUNDED', {}, 'unknown'],
      ['RECEIVED_IN_CASH', {}, 'unknown'],
      ['REFUND_IN_PROGRESS', {}, 'unknown'],
      ['CHARGEBACK_REQUESTED', {}, 'unknown'],
      ['ESTADO_NOVO', {}, 'unknown'],
    ])('%s %j vira %s, e só o recebido leva valores', async (status, overrides, expected) => {
      const { asaas, gateway } = build();
      asaas.add({ status, externalReference: 'pay-1', ...overrides });
      const paid = expected === 'confirmed';
      expect(await gateway.getCharge({ externalReference: 'pay-1' })).toMatchObject({
        status: expected,
        chargedCents: paid ? 33_710 : null,
        feeCents: paid ? 199 : null,
        netCents: paid ? 33_511 : null,
      });
    });

    it('sem cobrança: nulo, e a de outra referência nunca entra', async () => {
      const { asaas } = build();
      const other = asaas.add({ status: 'RECEIVED', externalReference: 'pay-10' });
      const { gateway } = build({
        fetch: () => Promise.resolve(Response.json({ hasMore: false, data: [other] })),
      });
      expect(await gateway.getCharge({ externalReference: 'pay-1' })).toBeNull();
    });

    it('duplicada: a recebida fala pela outra; duas recebidas somam, e o log acusa', async () => {
      const { asaas, gateway } = build();
      const open = asaas.add({ externalReference: 'pay-1' });
      const received = asaas.add({ externalReference: 'pay-1', status: 'RECEIVED' });
      expect(await gateway.getCharge({ externalReference: 'pay-1' })).toMatchObject({
        gatewayPaymentId: received.id,
        chargedCents: 33_710,
      });
      open.status = 'RECEIVED';
      expect(await gateway.getCharge({ externalReference: 'pay-1' })).toMatchObject({
        status: 'confirmed',
        chargedCents: 67_420,
      });
      expect(logs.join()).toContain('Cobrança duplicada');
    });

    it.each([
      ['CONFIRMED', 'under_review'],
      ['ESTADO_NOVO', 'unknown'],
    ])('duplicada em aberto não esconde a outra em %s', async (status, expected) => {
      const { asaas, gateway } = build();
      asaas.add({ externalReference: 'pay-1' });
      asaas.add({ externalReference: 'pay-1', status });
      expect(await gateway.getCharge({ externalReference: 'pay-1' })).toMatchObject({
        status: expected,
      });
    });

    it('a lista que não termina não passa por completa: gateway fora do ar', async () => {
      const fetch = jest.fn(() => Promise.resolve(Response.json({ hasMore: true, data: [] })));
      const { gateway } = build({ fetch });
      await expect(gateway.getCharge({ externalReference: 'pay-1' })).rejects.toThrow(
        GatewayUnavailableError,
      );
      expect(fetch).toHaveBeenCalledTimes(200);
    });

    it.each([
      [
        'sem valor',
        { hasMore: false, data: [{ id: 'x', status: 'RECEIVED', billingType: 'PIX' }] },
      ],
      ['sem lista', {}],
    ])('resposta %s nunca vira pago: gateway fora do ar', async (_name, body) => {
      const { gateway } = build({ fetch: () => Promise.resolve(Response.json(body)) });
      await expect(gateway.getCharge({ externalReference: 'pay-1' })).rejects.toThrow(
        GatewayUnavailableError,
      );
    });
  });

  it('B2-8 - a lista percorre as páginas, agrupa por referência e mantém as sem referência', async () => {
    const { asaas, gateway } = build();
    for (let index = 0; index < 150; index++) asaas.add({ externalReference: `pay-${index}` });
    asaas.add({ externalReference: 'pay-0', status: 'RECEIVED' });
    asaas.add();
    asaas.add();
    const charges = await gateway.listCharges({
      from: new Date('2026-12-12T01:00:00Z'),
      to: new Date('2026-12-14T01:00:00Z'),
    });
    expect(charges).toHaveLength(152);
    expect(charges.find(({ externalReference }) => externalReference === 'pay-0')?.status).toBe(
      'confirmed',
    );
    expect(charges.filter(({ externalReference }) => externalReference === '')).toHaveLength(2);
  });

  describe('cancelar (RN07)', () => {
    it('remove a cobrança e a duplicada em aberto', async () => {
      const { asaas, gateway } = build();
      const { id } = asaas.add({ externalReference: 'pay-1' });
      asaas.add({ externalReference: 'pay-1', status: 'OVERDUE' });
      expect(await gateway.cancelCharge({ gatewayPaymentId: id })).toEqual({ result: 'canceled' });
      expect(asaas.payments.every(({ deleted }) => deleted)).toBe(true);
      expect(await gateway.cancelCharge({ gatewayPaymentId: id })).toEqual({ result: 'canceled' });
    });

    it('513 - a devolvida inteira não segura a duplicada em aberto', async () => {
      const { asaas, gateway } = build();
      asaas.add({
        externalReference: 'pay-1',
        status: 'REFUNDED',
        refunds: [{ status: 'DONE', value: 337.1 }],
      });
      const open = asaas.add({ externalReference: 'pay-1' });
      expect(await gateway.cancelCharge({ gatewayPaymentId: open.id })).toEqual({
        result: 'canceled',
      });
      expect(open.deleted).toBe(true);
      expect(await gateway.getCharge({ externalReference: 'pay-1' })).toMatchObject({
        status: 'refunded',
      });
    });

    it.each(['RECEIVED', 'CONFIRMED', 'ESTADO_NOVO'])(
      '511(3) - em %s, não remove nada',
      async (status) => {
        const { asaas, gateway } = build();
        const { id } = asaas.add({ externalReference: 'pay-1', status });
        expect(await gateway.cancelCharge({ gatewayPaymentId: id })).toEqual({
          result: 'already_paid',
        });
        expect(asaas.calls.some(({ method }) => method === 'DELETE')).toBe(false);
      },
    );

    it('paga entre a consulta e a remoção: já paga', async () => {
      const { asaas } = build();
      const payment = asaas.add({ externalReference: 'pay-1' });
      const { gateway } = build({
        fetch: (url, init) => {
          if (init.method === 'DELETE') payment.status = 'RECEIVED';
          return asaas.fetch(url, init);
        },
      });
      expect(await gateway.cancelCharge({ gatewayPaymentId: payment.id })).toEqual({
        result: 'already_paid',
      });
    });
  });

  it.each([
    [401, true],
    [403, true],
    [429, true],
    [500, false],
    [302, false],
  ])('HTTP %s: gateway fora do ar, sem repetir nem registrar o corpo', async (status, isError) => {
    const error = jest.spyOn(Logger.prototype, 'error');
    const fetch = jest.fn(() => Promise.resolve(new Response('CPF 52998224725', { status })));
    const { gateway } = build({ fetch });
    await expect(gateway.createCustomer({ name: 'Ana', taxId: '1' })).rejects.toThrow(
      GatewayUnavailableError,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logs.join()).not.toMatch(/52998224725|aact/);
    expect(error.mock.calls.length > 0).toBe(isError);
  });

  it('511(7) - cartão, estorno e repasse respondem fora do ar, sem chamar o Asaas', async () => {
    const { asaas, gateway } = build();
    for (const call of [
      () => gateway.chargeCard(),
      () => gateway.refundCharge(),
      () => gateway.sendPixTransfer(),
      () => gateway.getPixTransfer(),
    ])
      await expect(call()).rejects.toThrow(GatewayUnavailableError);
    expect(asaas.calls).toEqual([]);
  });

  it('Testar a conexão consulta a conta', async () => {
    const { asaas, gateway } = build();
    expect(await gateway.testConnection()).toEqual({ ok: true });
    expect(asaas.calls[0].path).toBe('/v3/myAccount/status/');
  });

  it.each([
    [429, {}, true],
    [403, { 'Retry-After': '3600' }, true],
    [403, {}, false],
    [503, {}, false],
  ] as const)(
    '515(3) - HTTP %s com %j: cota esgotada: %s, sem repetir a chamada',
    async (status, headers, limited) => {
      const fetch = jest
        .fn()
        .mockImplementation(() => Promise.resolve(new Response('{}', { status, headers })));
      const { gateway } = build({ fetch });
      const error: unknown = await gateway
        .getCharge({ externalReference: 'pay-1' })
        .catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(GatewayUnavailableError);
      expect(error instanceof GatewayRateLimitedError).toBe(limited);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('RN09 - só a fila ligada e interrompida conta como parada', async () => {
    const { asaas, gateway } = build();
    asaas.webhooks.push(
      { id: 'ok', enabled: true, interrupted: false },
      { id: 'parada', enabled: true, interrupted: true },
      { id: 'desligada', enabled: false, interrupted: true },
    );
    expect(await gateway.interruptedWebhooks()).toEqual([{ id: 'parada' }]);
  });

  it('RN03 - o copia e cola de uma cobrança que já existe, com o prazo em Brasília', async () => {
    const { asaas, gateway } = build();
    const { id } = asaas.add();
    expect(await gateway.getPixCode({ gatewayPaymentId: id })).toEqual({
      pixCopyPaste: `pix-${id}`,
      expiresAt: new Date('2030-01-02T02:59:59Z'),
    });
    expect(posts(asaas)).toBe(0);
  });
});
