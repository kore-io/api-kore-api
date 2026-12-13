import type { AsaasFetch } from '@/modules/billing/infrastructure/backoffice/asaas-gateway/asaas-http';

interface FakePayment {
  id: string;
  status: string;
  billingType: string;
  value: number;
  netValue: number;
  dueDate: string;
  dateCreated: string;
  externalReference: string | null;
  installment?: string;
  deleted: boolean;
  refunds: { status: string; value: number }[] | null;
}

/**
 * O Asaas em memória, no lugar da rede: só as rotas que o adaptador usa, no
 * formato da documentação. Nenhuma chamada sai da máquina.
 */
export class FakeAsaas {
  readonly payments: FakePayment[] = [];
  readonly customers: Record<string, unknown>[] = [];
  readonly calls: { method: string; path: string; headers: Record<string, string> }[] = [];
  /** A próxima chamada que combinar cria a cobrança e fica sem resposta. */
  timeoutAfter: string | null = null;
  /** A cobrança criada ainda não aparece na listagem. */
  listingLags = false;
  /** A próxima chamada cujo caminho termina assim responde com esse status. */
  failNext: { method?: string; path: string; status: number; body?: object } | null = null;
  readonly webhooks: { id: string; enabled: boolean; interrupted: boolean }[] = [];
  /** Removida, a cobrança some da listagem. */
  hidesDeleted = false;
  expirationDate = '2030-01-01 23:59:59';

  readonly fetch: AsaasFetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const method = init.method ?? 'GET';
    this.calls.push({ method, path: pathname, headers: init.headers as Record<string, string> });
    if (
      this.failNext &&
      pathname.endsWith(this.failNext.path) &&
      (this.failNext.method ?? method) === method
    ) {
      const { status, body } = this.failNext;
      this.failNext = null;
      return new Response(JSON.stringify(body ?? {}), { status });
    }
    const answer = this.route({
      method,
      pathname,
      query: searchParams,
      body: init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {},
    });
    if (this.timeoutAfter === `${method} ${pathname}`) {
      this.timeoutAfter = null;
      throw new DOMException('timeout', 'TimeoutError');
    }
    return Promise.resolve(
      new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 }),
    );
  };

  add(overrides: Partial<FakePayment> = {}): FakePayment {
    const payment: FakePayment = {
      id: `pay_${this.payments.length + 1}_${Math.random().toString(36).slice(2)}`,
      status: 'PENDING',
      billingType: 'PIX',
      value: 337.1,
      netValue: 335.11,
      dueDate: '2030-01-01',
      dateCreated: '2029-12-31',
      externalReference: null,
      deleted: false,
      refunds: null,
      ...overrides,
    };
    this.payments.push(payment);
    return payment;
  }

  private route({
    method,
    pathname,
    query,
    body,
  }: {
    method: string;
    pathname: string;
    query: URLSearchParams;
    body: Record<string, unknown>;
  }): { status?: number; body: unknown } {
    if (pathname === '/v3/customers') {
      this.customers.push(body);
      return { body: { id: `cus_${this.customers.length}` } };
    }
    if (pathname === '/v3/webhooks') return { body: { hasMore: false, data: this.webhooks } };
    if (pathname === '/v3/myAccount/status/') return { body: { general: 'APPROVED' } };
    if (pathname === '/v3/payments' && method === 'POST') {
      const value = body.value as number;
      return {
        body: this.add({
          value,
          netValue: Math.round(value * 100 - 199) / 100,
          dueDate: body.dueDate as string,
          billingType: body.billingType as string,
          externalReference: body.externalReference as string,
        }),
      };
    }
    if (pathname === '/v3/payments') {
      const reference = query.get('externalReference');
      const found = this.payments.filter(
        (payment) =>
          (reference === null || payment.externalReference === reference) &&
          !this.listingLags &&
          !(this.hidesDeleted && payment.deleted),
      );
      const offset = Number(query.get('offset'));
      const limit = Number(query.get('limit'));
      return {
        body: { hasMore: offset + limit < found.length, data: found.slice(offset, offset + limit) },
      };
    }
    const [, , , id, action] = pathname.split('/');
    const payment = this.payments.find((candidate) => candidate.id === id);
    if (!payment) return { status: 404, body: {} };
    if (action === 'pixQrCode')
      return { body: { payload: `pix-${payment.id}`, expirationDate: this.expirationDate } };
    if (method === 'DELETE') {
      if (!['PENDING', 'OVERDUE'].includes(payment.status))
        return { status: 400, body: { errors: [{ code: 'invalid_action', description: 'x' }] } };
      payment.deleted = true;
      return { body: { deleted: true, id: payment.id } };
    }
    return { body: payment };
  }
}

/** A trava em memória: solta ou fica presa, sem o prazo. */
export class FakeChargeLock {
  readonly held = new Set<string>();

  acquire({ reference }: { reference: string }) {
    if (this.held.has(reference)) return Promise.resolve(null);
    this.held.add(reference);
    return Promise.resolve({
      release: () => {
        this.held.delete(reference);
        return Promise.resolve();
      },
    });
  }
}
