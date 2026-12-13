import type { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import {
  type GatewayCharge,
  GatewayRateLimitedError,
  GatewayRefusedError,
  GatewayUnavailableError,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import type { PaymentLedger } from '@/modules/billing/application/ports/payment-ledger.port';
import type {
  PaymentReconciliationReader,
  ReconcilingPayment,
} from '@/modules/billing/application/ports/payment-reconciliation.reader.port';
import type { ReconciliationProgressState } from '@/modules/billing/application/ports/reconciliation-progress.port';
import { ReconcilePayments } from './reconcile-payments.use-case';
import type { SyncPaymentWithGateway } from './sync-payment.use-case';

const now = new Date('2026-08-11T18:30:00Z');

function pending(id: string, overrides: Partial<ReconcilingPayment> = {}): ReconcilingPayment {
  return {
    id,
    weddingId: 'w1',
    kind: 'publication',
    method: 'pix',
    status: 'pending',
    shortCode: 4821,
    amountCents: 33710,
    gatewayChargedCents: null,
    pixCopyPaste: `pix-${id}`,
    // Vencido: criado há mais de 24 h, vencimento ontem.
    dueAt: new Date('2026-08-11T18:20:00Z'),
    createdAt: new Date('2026-08-10T18:20:00Z'),
    refundRequestedAt: null,
    refundFailedAt: null,
    ...overrides,
  };
}

function charge(id: string, status: GatewayCharge['status']): GatewayCharge {
  return {
    gatewayPaymentId: `gw-${id}`,
    externalReference: id,
    status,
    chargedCents: status === 'confirmed' ? 33710 : null,
    feeCents: null,
    netCents: null,
    cardLast4: null,
    failureReason: null,
    disputeDeadline: null,
    installments: [],
  };
}

function build({
  payments,
  gateway,
  state = null,
}: {
  payments: Partial<PaymentReconciliationReader>;
  gateway: Partial<PaymentGateway>;
  state?: ReconciliationProgressState | null;
}) {
  const sync = {
    execute: jest
      .fn()
      .mockImplementation(({ charge: c }: { charge: GatewayCharge }) =>
        Promise.resolve(c.status === 'confirmed' ? 'applied' : 'canceled'),
      ),
    cancelWithoutCharge: jest.fn().mockResolvedValue('canceled'),
  };
  const ledger = {
    openAlert: jest.fn().mockResolvedValue(undefined),
    recordPixCode: jest.fn().mockResolvedValue(true),
  };
  const progress = {
    load: jest.fn().mockResolvedValue(state),
    save: jest.fn().mockResolvedValue(undefined),
  };
  const transaction = { run: (work: () => Promise<unknown>) => work() };
  const useCase = new ReconcilePayments(
    {
      refundsNeverAttempted: jest.fn().mockResolvedValue([]),
      ...payments,
    } as PaymentReconciliationReader,
    { name: 'asaas', listCharges: jest.fn().mockResolvedValue([]), ...gateway } as PaymentGateway,
    ledger as unknown as PaymentLedger,
    transaction as unknown as BackofficeTransaction,
    sync as unknown as SyncPaymentWithGateway,
    { enqueue: jest.fn().mockResolvedValue(undefined), enqueueCancel: jest.fn() },
    progress,
  );
  return { useCase, sync, ledger, progress };
}

describe('ReconcilePayments (Publicar e pagar RN11)', () => {
  it('RN11 - a falha num pagamento não para a rodada: o seguinte é conferido', async () => {
    const getCharge = jest
      .fn()
      .mockRejectedValueOnce(new GatewayUnavailableError())
      .mockResolvedValueOnce(charge('p2', 'confirmed'));
    const { useCase, sync } = build({
      payments: {
        stalePending: jest.fn().mockResolvedValue([pending('p1'), pending('p2')]),
      },
      gateway: { getCharge },
    });
    const tally = await useCase.pending({ now });
    expect(tally).toEqual({ checked: 2, changed: 1, alerts: 0, errors: 1 });
    expect(sync.execute).toHaveBeenCalledWith(expect.objectContaining({ paymentId: 'p2', now }));
  });

  it('RN11 - Pix vencido que o gateway diz pago no cancelamento: a segunda consulta aplica, sem motivo de vencido perdido', async () => {
    const getCharge = jest
      .fn()
      .mockResolvedValueOnce(charge('p1', 'pending'))
      .mockResolvedValueOnce(charge('p1', 'confirmed'));
    const cancelCharge = jest.fn().mockResolvedValue({ result: 'already_paid' });
    const { useCase, sync } = build({
      payments: {
        stalePending: jest.fn().mockResolvedValue([pending('p1')]),
      },
      gateway: { getCharge, cancelCharge },
    });
    await useCase.pending({ now });
    expect(cancelCharge).toHaveBeenCalledWith({ gatewayPaymentId: 'gw-p1' });
    expect(sync.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: 'p1',
        charge: expect.objectContaining({ status: 'confirmed' }),
        cancelReason: 'pix_expired',
      }),
    );
  });

  it.each([
    ['canceled', true],
    ['already_paid', false],
  ] as const)(
    'RN11 - a cobrança some da consulta depois do cancelamento (%s): vira cancelada: %s',
    async (result, canceled) => {
      const getCharge = jest
        .fn()
        .mockResolvedValueOnce(charge('p1', 'overdue'))
        .mockResolvedValueOnce(null);
      const { useCase, sync } = build({
        payments: { stalePending: jest.fn().mockResolvedValue([pending('p1')]) },
        gateway: { getCharge, cancelCharge: jest.fn().mockResolvedValue({ result }) },
      });
      const tally = await useCase.pending({ now });
      expect(tally).toMatchObject({ checked: 1, changed: canceled ? 1 : 0, errors: 0 });
      if (canceled)
        expect(sync.execute).toHaveBeenCalledWith({
          paymentId: 'p1',
          charge: charge('p1', 'canceled'),
          now,
          cancelReason: 'pix_expired',
        });
      else expect(sync.execute).not.toHaveBeenCalled();
      expect(sync.cancelWithoutCharge).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['under_review', '2026-08-10T18:20:00Z', 0],
    ['under_review', '2026-08-07T18:00:00Z', 1],
    ['unknown', '2026-08-10T18:20:00Z', 1],
  ] as const)(
    'Decisões 511(3) e 513 - Pix vencido em %s, criado em %s: não cancela nem muda; alertas: %s',
    async (status, createdAt, alerts) => {
      const cancelCharge = jest.fn();
      const { useCase, sync, ledger } = build({
        payments: {
          stalePending: jest
            .fn()
            .mockResolvedValue([pending('p1', { createdAt: new Date(createdAt) })]),
        },
        gateway: { getCharge: jest.fn().mockResolvedValue(charge('p1', status)), cancelCharge },
      });
      sync.execute.mockResolvedValue('unchanged');
      expect(await useCase.pending({ now })).toMatchObject({ changed: 0, alerts, errors: 0 });
      expect(cancelCharge).not.toHaveBeenCalled();
      expect(ledger.openAlert).toHaveBeenCalledTimes(alerts);
      // A análise que passou do prazo alerta e também chega à tela (516(2)).
      expect(sync.execute).toHaveBeenCalledWith({
        paymentId: 'p1',
        charge: charge('p1', status),
        now,
      });
    },
  );

  it('RN11 - o Pix ainda no prazo não é cancelado no gateway', async () => {
    const cancelCharge = jest.fn();
    const { useCase, sync } = build({
      payments: {
        stalePending: jest
          .fn()
          .mockResolvedValue([pending('p1', { dueAt: new Date('2026-08-12T18:20:00Z') })]),
      },
      gateway: { getCharge: jest.fn().mockResolvedValue(charge('p1', 'pending')), cancelCharge },
    });
    await useCase.pending({ now });
    expect(cancelCharge).not.toHaveBeenCalled();
    expect(sync.execute).toHaveBeenCalledWith(
      expect.not.objectContaining({ cancelReason: 'pix_expired' }),
    );
  });

  it('RN11 - sem cobrança no gateway: cancela o pendente sem o id do gateway', async () => {
    const { useCase, sync } = build({
      payments: {
        stalePending: jest.fn().mockResolvedValue([pending('p1', { method: 'card' })]),
      },
      gateway: { getCharge: jest.fn().mockResolvedValue(null) },
    });
    await useCase.pending({ now });
    expect(sync.cancelWithoutCharge).toHaveBeenCalledWith({ paymentId: 'p1', now });
  });

  it('RN05 (sugestão do Crivo) - o estorno pedido há mais de 7 dias que o gateway não fez: alerta', async () => {
    const stuck = pending('p1', {
      status: 'refund_requested',
      refundRequestedAt: new Date('2026-08-01T12:00:00Z'),
    });
    const fresh = pending('p2', {
      status: 'refund_requested',
      refundRequestedAt: new Date('2026-08-10T12:00:00Z'),
    });
    const { useCase, sync, ledger } = build({
      payments: { settled: jest.fn().mockResolvedValue([stuck, fresh]) },
      gateway: {
        getCharge: jest
          .fn()
          .mockImplementation(({ externalReference }: { externalReference: string }) =>
            Promise.resolve(charge(externalReference, 'confirmed')),
          ),
      },
    });
    sync.execute.mockResolvedValue('already_confirmed');
    const tally = await useCase.settled({ now });
    expect(tally).toMatchObject({ checked: 2, alerts: 1 });
    expect(ledger.openAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'webhook_failure',
        entityId: 'p1',
        data: expect.objectContaining({ reason: 'refund_not_concluded' }),
      }),
    );
  });

  it('RN03 - a resposta da cobrança se perdeu: o pendente no prazo ganha o copia e cola e o prazo do código', async () => {
    const lost = pending('p1', {
      pixCopyPaste: null,
      dueAt: null,
      createdAt: new Date('2026-08-11T18:20:00Z'),
    });
    const getPixCode = jest
      .fn()
      .mockResolvedValueOnce({
        pixCopyPaste: 'pix-1',
        expiresAt: new Date('2026-08-12T02:59:59Z'),
      })
      .mockResolvedValueOnce({ pixCopyPaste: 'pix-1', expiresAt: null });
    const { useCase, sync, ledger } = build({
      payments: { stalePending: jest.fn().mockResolvedValue([lost]) },
      gateway: { getCharge: jest.fn().mockResolvedValue(charge('p1', 'pending')), getPixCode },
    });
    sync.execute.mockResolvedValue('unchanged');
    expect(await useCase.pending({ now })).toMatchObject({ changed: 1, errors: 0 });
    expect(ledger.recordPixCode).toHaveBeenLastCalledWith({
      paymentId: 'p1',
      gatewayPaymentId: 'gw-p1',
      pixCopyPaste: 'pix-1',
      dueAt: new Date('2026-08-12T02:59:59Z'),
    });
    await useCase.pending({ now });
    expect(ledger.recordPixCode).toHaveBeenLastCalledWith(
      expect.objectContaining({ dueAt: new Date('2026-08-12T18:20:00Z') }),
    );
  });

  it('RN11 - o Pix vencido sem o copia e cola é cancelado, sem buscar o código', async () => {
    const getPixCode = jest.fn();
    const cancelCharge = jest.fn().mockResolvedValue({ result: 'canceled' });
    const { useCase } = build({
      payments: {
        stalePending: jest.fn().mockResolvedValue([pending('p1', { pixCopyPaste: null })]),
      },
      gateway: {
        getCharge: jest.fn().mockResolvedValue(charge('p1', 'pending')),
        cancelCharge,
        getPixCode,
      },
    });
    await useCase.pending({ now });
    expect(cancelCharge).toHaveBeenCalledTimes(1);
    expect(getPixCode).not.toHaveBeenCalled();
  });

  it.each(['disputed', 'refund_requested'] as const)(
    'RN09 - o %s que soma mais no gateway não abre o alerta de valor',
    async (status) => {
      const { useCase, sync, ledger } = build({
        payments: {
          settled: jest
            .fn()
            .mockResolvedValue([pending('p1', { status, gatewayChargedCents: 33_710 })]),
        },
        gateway: {
          getCharge: jest
            .fn()
            .mockResolvedValue({ ...charge('p1', 'confirmed'), chargedCents: 67_420 }),
        },
      });
      sync.execute.mockResolvedValue('already_confirmed');
      expect(await useCase.settled({ now })).toMatchObject({ checked: 1, alerts: 0 });
      expect(ledger.openAlert).not.toHaveBeenCalled();
    },
  );

  it.each([
    [67_420, 1],
    [33_710, 0],
    [20_000, 0],
  ])(
    'RN09 - o pago de 33710 que o gateway diz ter recebido %s: alertas de valor: %s',
    async (chargedCents, alerts) => {
      const { useCase, sync, ledger } = build({
        payments: {
          settled: jest
            .fn()
            .mockResolvedValue([pending('p1', { status: 'paid', gatewayChargedCents: 33_710 })]),
        },
        gateway: {
          getCharge: jest.fn().mockResolvedValue({ ...charge('p1', 'confirmed'), chargedCents }),
        },
      });
      sync.execute.mockResolvedValue('already_confirmed');
      expect(await useCase.settled({ now })).toMatchObject({ checked: 1, alerts });
      expect(ledger.openAlert).toHaveBeenCalledTimes(alerts);
      if (alerts)
        expect(ledger.openAlert).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'gateway_amount_mismatch',
            entityId: 'p1',
            data: { shortCode: 4821, chargedCents, amountCents: 33_710, applied: true },
          }),
        );
    },
  );

  it('527 - o pagamento estornado entre a leitura e a trava não abre alerta de parcela atrasada', async () => {
    const late = [
      { number: 1, expectedAt: new Date('2026-07-01T12:00:00Z'), receivedAt: null },
    ] as GatewayCharge['installments'];
    const openedWith = async (status: string) => {
      const { useCase, ledger, sync } = build({
        payments: {
          byReferences: jest.fn().mockResolvedValue([]),
          settled: jest.fn().mockResolvedValue([pending('p1', { method: 'card', status: 'paid' })]),
        },
        gateway: {
          getCharge: jest
            .fn()
            .mockResolvedValue({ ...charge('p1', 'confirmed'), installments: late }),
        },
      });
      sync.execute.mockResolvedValue('already_confirmed');
      Object.assign(ledger, {
        lock: jest.fn().mockResolvedValue({ payment: { status, installments: 1 } }),
        installments: jest.fn().mockResolvedValue(late),
      });
      await useCase.daily({ now });
      const opened = ledger.openAlert.mock.calls as [{ type: string }][];
      return opened.filter(([alert]) => alert.type === 'installment_late');
    };
    expect(await openedWith('paid')).toHaveLength(1);
    expect(await openedWith('refunded')).toHaveLength(0);
  });

  it('RN09 - a fila de webhooks parada abre um alerta por fila', async () => {
    const { useCase, ledger } = build({
      payments: {},
      gateway: { interruptedWebhooks: jest.fn().mockResolvedValue([{ id: 'wh-1' }]) },
    });
    expect(await useCase.webhooks()).toMatchObject({ alerts: 1, errors: 0 });
    expect(ledger.openAlert).toHaveBeenCalledWith({
      type: 'webhook_failure',
      weddingId: null,
      entityType: 'gateway_webhook',
      entityId: 'wh-1',
      data: { reason: 'webhook_interrupted' },
    });
  });

  describe('a cota do gateway (decisão 515(3))', () => {
    const ids = ['a', 'b', 'c', 'd'];
    /** A leitura de verdade em memória: depois de afterId, até untilId. */
    const settled = jest.fn(
      ({ afterId, untilId }: { afterId: string | null; untilId?: string | null }) =>
        Promise.resolve(
          ids
            .filter((id) => (!afterId || id > afterId) && (!untilId || id <= untilId))
            .map((id) => pending(id, { status: 'paid' })),
        ),
    );
    beforeEach(() => settled.mockClear());
    /** Atende `quota` consultas e depois recusa. */
    const limited = (quota: number) => {
      const checked: string[] = [];
      const getCharge = jest.fn(({ externalReference }: { externalReference: string }) => {
        if (checked.length >= quota) return Promise.reject(new GatewayRateLimitedError());
        checked.push(externalReference);
        return Promise.resolve(charge(externalReference, 'confirmed'));
      });
      return { checked, getCharge };
    };
    const run = async (quota: number, state: ReconciliationProgressState | null) => {
      const { checked, getCharge } = limited(quota);
      const built = build({ payments: { settled }, gateway: { getCharge }, state });
      built.sync.execute.mockResolvedValue('already_confirmed');
      const tally = await built.useCase.daily({ now });
      return { ...built, checked, getCharge, tally };
    };

    it('para na hora, grava onde parou sem fechar o dia e alerta', async () => {
      const { checked, getCharge, progress, ledger, tally } = await run(2, null);
      expect(checked).toEqual(['a', 'b']);
      expect(getCharge).toHaveBeenCalledTimes(3);
      expect(tally).toMatchObject({ stopped: true, alerts: 1 });
      expect(progress.save).toHaveBeenCalledWith({ completedDay: '2026-08-10', afterId: 'b' });
      expect(ledger.openAlert).toHaveBeenCalledWith({
        type: 'webhook_failure',
        weddingId: null,
        entityType: 'gateway_reconciliation',
        entityId: 'asaas',
        data: { reason: 'reconciliation_incomplete', round: 'daily', checked: 3 },
      });
    });

    it('já parada nos repasses: não chama o gateway, guarda o dia em aberto e alerta', async () => {
      const state = { completedDay: '2026-08-09', afterId: 'b' };
      const { getCharge } = limited(10);
      const listCharges = jest.fn();
      const { useCase, ledger, progress } = build({
        payments: { settled },
        gateway: { getCharge, listCharges },
        state,
      });
      expect(await useCase.daily({ now, gatewayStopped: true })).toMatchObject({ stopped: true });
      expect(getCharge).not.toHaveBeenCalled();
      expect(listCharges).not.toHaveBeenCalled();
      expect(progress.save).toHaveBeenCalledWith(state);
      expect(ledger.openAlert).toHaveBeenCalledTimes(1);
    });

    it('a seguinte continua dali, dá a volta, inclui os dias que faltaram e fecha o dia', async () => {
      const state = { completedDay: '2026-08-09', afterId: 'b' };
      const { checked, progress, ledger } = await run(10, state);
      expect(checked).toEqual(['c', 'd', 'a', 'b']);
      expect(settled.mock.calls[0][0]).toMatchObject({ monthDays: [10, 11] });
      expect(progress.save).toHaveBeenCalledWith({ completedDay: '2026-08-11', afterId: null });
      expect(ledger.openAlert).not.toHaveBeenCalled();
    });

    it('parada de novo depois da volta: o ponto novo, e o dia continua aberto', async () => {
      const state = { completedDay: '2026-08-09', afterId: 'b' };
      const { progress } = await run(3, state);
      expect(progress.save).toHaveBeenCalledWith({ completedDay: '2026-08-09', afterId: 'a' });
    });

    it('sem cota já na lista: não consulta pagamento nem perde o ponto', async () => {
      const state = { completedDay: '2026-08-09', afterId: 'b' };
      const getCharge = jest.fn();
      const { useCase, progress } = build({
        payments: { settled },
        gateway: {
          getCharge,
          listCharges: jest.fn().mockRejectedValue(new GatewayRateLimitedError()),
        },
        state,
      });
      expect(await useCase.daily({ now })).toMatchObject({ stopped: true });
      expect(getCharge).not.toHaveBeenCalled();
      expect(progress.save).toHaveBeenCalledWith(state);
    });

    it('a lista fora do ar não impede os pagos', async () => {
      const { checked, getCharge } = limited(10);
      const { useCase, progress } = build({
        payments: { settled },
        gateway: {
          getCharge,
          listCharges: jest.fn().mockRejectedValue(new GatewayUnavailableError()),
        },
      });
      expect(await useCase.daily({ now })).toMatchObject({ errors: 1 });
      expect(checked).toEqual(ids);
      expect(progress.save).toHaveBeenCalledWith({ completedDay: '2026-08-11', afterId: null });
    });

    describe('o gateway fora do ar', () => {
      const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
      const payments = {
        byReferences: jest.fn().mockResolvedValue([]),
        settled: jest.fn(({ afterId }: { afterId: string | null }) =>
          Promise.resolve(
            many
              .filter((id) => !afterId || id > afterId)
              .map((id) => pending(id, { status: 'paid' })),
          ),
        ),
      };
      const daily = async (failing: string[], listCharges = jest.fn().mockResolvedValue([])) => {
        const getCharge = jest.fn(({ externalReference: id }: { externalReference: string }) =>
          failing.includes(id)
            ? Promise.reject(new GatewayUnavailableError())
            : Promise.resolve(charge(id, 'confirmed')),
        );
        const built = build({ payments, gateway: { getCharge, listCharges } });
        built.sync.execute.mockResolvedValue('already_confirmed');
        return { ...built, getCharge, tally: await built.useCase.daily({ now }) };
      };

      it('cinco falhas seguidas param a rodada: a seguinte retoma na primeira delas, com um alerta', async () => {
        const { getCharge, progress, ledger, tally } = await daily(many.slice(2));
        expect(getCharge).toHaveBeenCalledTimes(7);
        expect(tally).toMatchObject({ stopped: true, errors: 5, alerts: 1 });
        expect(progress.save).toHaveBeenCalledWith({ completedDay: '2026-08-10', afterId: 'b' });
        expect(ledger.openAlert).toHaveBeenCalledTimes(1);
      });

      it('a falha da lista conta na mesma sequência', async () => {
        const list = jest.fn().mockRejectedValue(new GatewayUnavailableError());
        const { getCharge, progress } = await daily(many, list);
        expect(getCharge).toHaveBeenCalledTimes(4);
        expect(progress.save).toHaveBeenCalledWith({ completedDay: '2026-08-10', afterId: null });
      });

      it('falhas isoladas não param nada, mesmo que somem mais de cinco', async () => {
        const { getCharge, progress, ledger, tally } = await daily([
          'a',
          'b',
          'c',
          'd',
          'f',
          'g',
          'h',
        ]);
        expect(getCharge).toHaveBeenCalledTimes(8);
        expect(tally.errors).toBe(7);
        expect(tally.stopped).toBeUndefined();
        expect(progress.save).toHaveBeenCalledWith({ completedDay: '2026-08-11', afterId: null });
        expect(ledger.openAlert).not.toHaveBeenCalled();
      });
    });

    describe('poucos pagamentos (decisão 519(2))', () => {
      const state = { completedDay: '2026-08-09', afterId: 'p0' };
      const open = state;
      const closed = { completedDay: '2026-08-11', afterId: null };
      const daily = async ({
        payments,
        answering = [],
        listWorks = false,
        error = new GatewayUnavailableError(),
      }: {
        payments: number;
        /** Os que o gateway responde; os outros falham. */
        answering?: string[];
        listWorks?: boolean;
        error?: Error;
      }) => {
        // Depois do ponto guardado (p0); na volta até ele, nenhum.
        const ids = Array.from({ length: payments }, (_, index) => `p${index + 1}`);
        const getCharge = jest.fn(({ externalReference: id }: { externalReference: string }) =>
          answering.includes(id) ? Promise.resolve(charge(id, 'confirmed')) : Promise.reject(error),
        );
        const built = build({
          payments: {
            byReferences: jest.fn().mockResolvedValue([]),
            settled: jest.fn(({ afterId }: { afterId: string | null }) =>
              Promise.resolve(afterId ? ids.map((id) => pending(id, { status: 'paid' })) : []),
            ),
          },
          gateway: {
            getCharge,
            listCharges: listWorks
              ? jest.fn().mockResolvedValue([])
              : jest.fn().mockRejectedValue(error),
          },
          state,
        });
        built.sync.execute.mockResolvedValue('already_confirmed');
        await built.useCase.daily({ now });
        return { ...built, getCharge };
      };

      // Com a lista, a quarta falha de pagamento é a quinta seguida (515(3)).
      it.each([
        [0, 0],
        [1, 1],
        [3, 3],
        [4, 4],
        [5, 4],
      ])(
        'nada responde, com %s pagamentos: %s consultados, o dia fica aberto no mesmo ponto, com um alerta',
        async (payments, consulted) => {
          const { getCharge, progress, ledger } = await daily({ payments });
          expect(getCharge).toHaveBeenCalledTimes(consulted);
          expect(progress.save).toHaveBeenCalledTimes(1);
          expect(progress.save).toHaveBeenCalledWith(open);
          expect(ledger.openAlert).toHaveBeenCalledTimes(1);
          expect(ledger.openAlert).toHaveBeenCalledWith(
            expect.objectContaining({
              entityType: 'gateway_reconciliation',
              data: { reason: 'reconciliation_incomplete', round: 'daily', checked: consulted },
            }),
          );
        },
      );

      it('o gateway recusa todas: a recusa não é consulta certa, e o ponto não anda', async () => {
        const { progress, ledger } = await daily({
          payments: 5,
          error: new GatewayRefusedError(['invalid_environment']),
        });
        expect(progress.save).toHaveBeenCalledWith(open);
        expect(ledger.openAlert).toHaveBeenCalledTimes(1);
      });

      it.each([0, 1, 4])(
        'a lista responde e os %s pagamentos falham: o dia fecha, e o que falha sempre não prende a conciliação',
        async (payments) => {
          const { progress, ledger } = await daily({ payments, listWorks: true });
          expect(progress.save).toHaveBeenCalledWith(closed);
          expect(ledger.openAlert).not.toHaveBeenCalled();
        },
      );

      it('a lista responde e cinco pagamentos falham: para, como na 515(3)', async () => {
        const { progress, ledger } = await daily({ payments: 5, listWorks: true });
        expect(progress.save).toHaveBeenCalledWith(open);
        expect(ledger.openAlert).toHaveBeenCalledTimes(1);
      });

      it.each(['p1', 'p2', 'p4'])(
        'a lista falha e só o %s de quatro responde: o dia fecha',
        async (id) => {
          const { progress, ledger } = await daily({ payments: 4, answering: [id] });
          expect(progress.save).toHaveBeenCalledWith(closed);
          expect(ledger.openAlert).not.toHaveBeenCalled();
        },
      );
    });

    it('a rodada dos pendentes também para e alerta', async () => {
      const { getCharge } = limited(0);
      const { useCase, ledger } = build({
        payments: { stalePending: jest.fn().mockResolvedValue([pending('p1'), pending('p2')]) },
        gateway: { getCharge },
      });
      expect(await useCase.pending({ now })).toMatchObject({ checked: 1, stopped: true });
      expect(getCharge).toHaveBeenCalledTimes(1);
      expect(ledger.openAlert).toHaveBeenCalledTimes(1);
    });
  });
});
