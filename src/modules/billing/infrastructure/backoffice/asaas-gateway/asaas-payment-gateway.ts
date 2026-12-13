import { Logger } from '@nestjs/common';
import { z } from 'zod';
import type { AppEnv } from '@/shared/config/env.schema';
import { localDate } from '@/shared/kernel/time/local-date';
import {
  type ChargeResult,
  type GatewayCharge,
  type GatewayTransfer,
  GatewayUnavailableError,
  type PaymentGateway,
  PixCodeUnavailableError,
  type WebhookVerification,
} from '@/modules/billing/application/ports/payment-gateway.port';
import {
  type AsaasPayment,
  centsToReais,
  chargeStatusOf,
  parse,
  parseAsaasPage,
  parseAsaasPayment,
  toGatewayCharge,
} from './asaas-charge';
import {
  ASAAS_SANDBOX_KEY_PREFIX,
  ASAAS_SANDBOX_URL,
  type AsaasFetch,
  AsaasHttp,
  AsaasRequestError,
} from './asaas-http';
import { verifyAsaasWebhook } from './asaas-webhook';
import type { ChargeLock } from './charge-lock';

/** As datas do Asaas são dias, sem hora nem fuso: o horário de Brasília. */
const ASAAS_TIMEZONE = 'America/Sao_Paulo';
const PAGE_SIZE = 100;
/** Trava contra uma paginação que não termina: 20 mil cobranças na janela. */
const MAX_PAGES = 200;

const idSchema = z.object({ id: z.string().min(1) });
const pixQrCodeSchema = z.object({
  payload: z.string().min(1),
  expirationDate: z.string().nullish(),
});
const webhooksSchema = z.object({
  hasMore: z.boolean(),
  data: z.array(
    z.object({ id: z.string().min(1), enabled: z.boolean(), interrupted: z.boolean() }),
  ),
});
const deletedSchema = z.object({ deleted: z.boolean() });

/**
 * O Asaas na porta PaymentGateway (Publicar e pagar RN14; decisão 511): o
 * cliente do pagador e o Pix. Cartão, estorno e repasse ainda não existem aqui
 * e respondem como gateway fora do ar, sem chamar nada.
 *
 * Só sobe em homolog e com chave do sandbox (511(6)): é a segunda barreira,
 * além do env.schema, e o endereço de produção nem está no código.
 */
export class AsaasPaymentGateway implements PaymentGateway {
  readonly name = 'asaas' as const;
  private readonly logger = new Logger('AsaasPaymentGateway');
  private readonly http: AsaasHttp;

  constructor(
    private readonly options: {
      appEnv: AppEnv;
      apiKey: string;
      webhookSecret: string;
      chargeLock: ChargeLock;
      fetch?: AsaasFetch;
    },
  ) {
    if (options.appEnv !== 'homolog')
      throw new Error(`Asaas recusado com APP_ENV ${options.appEnv} (decisão 511(6)).`);
    if (!options.apiKey.startsWith(ASAAS_SANDBOX_KEY_PREFIX))
      throw new Error('Asaas recusado: a chave não é do sandbox (decisão 511(6)).');
    this.http = new AsaasHttp({
      baseUrl: ASAAS_SANDBOX_URL,
      apiKey: options.apiKey,
      fetch: options.fetch,
    });
  }

  /** Sem os avisos do Asaas ao pagador, que são pagos: o Kore já avisa (D23). */
  async createCustomer({ name, taxId }: { name: string; taxId: string }) {
    const body = await this.http.post({
      path: '/v3/customers',
      body: {
        name,
        cpfCnpj: taxId.replace(/[^0-9A-Za-z]/g, '').toUpperCase(),
        notificationDisabled: true,
      },
    });
    return { customerId: parse({ schema: idSchema, body }).id };
  }

  /**
   * Cria a cobrança uma vez só por referência. O Asaas não deduplica: antes de
   * criar, procura a que já existe, com uma trava entre processos. A trava só é
   * solta quando achou a existente ou quando o Asaas recusou. Depois de criar,
   * com ou sem resposta, ela vence sozinha: a cobrança pode existir e ainda não
   * aparecer na busca, e o id só é gravado depois deste método.
   */
  async chargePix(input: {
    customerId: string;
    externalReference: string;
    amountCents: number;
    dueAt: Date;
    description: string;
  }): Promise<ChargeResult> {
    const payment = await this.findOrCreate(input);
    const status = chargeStatusOf(payment);
    const waiting = status === 'pending' || status === 'overdue';
    const pix = waiting
      ? await this.pixCode({ id: payment.id }).catch(() => {
          throw new PixCodeUnavailableError({ gatewayPaymentId: payment.id, dueAt: input.dueAt });
        })
      : null;
    return {
      gatewayPaymentId: payment.id,
      // O já pago também sai como pendente: quem publica é a consulta (RN04).
      outcome: 'pending',
      pixCopyPaste: pix?.payload ?? null,
      dueAt: earliest({ dueAt: input.dueAt, expiresAt: pix?.expiresAt ?? null }),
      cardLast4: null,
      failureReason: null,
      nextAction: { type: 'none' },
    };
  }

  /** O cartão espera o sandbox provar a fatura parcelada (decisão 511(2)). */
  chargeCard(): Promise<ChargeResult> {
    return this.unsupported('cartão');
  }

  /**
   * Remove a cobrança e as outras em aberto com a mesma referência. A já paga,
   * a retida em análise e a de estado desconhecido não são removidas (511(3)).
   */
  async cancelCharge({ gatewayPaymentId }: { gatewayPaymentId: string }) {
    const payment = await this.byId({ id: gatewayPaymentId });
    const siblings = payment.externalReference
      ? await this.byReference({ externalReference: payment.externalReference })
      : [];
    const all = [payment, ...siblings.filter((sibling) => sibling.id !== payment.id)];
    // A devolvida inteira não segura a outra em aberto (decisão 513).
    const over = ['canceled', 'refunded'];
    if (all.some((charge) => !isOpen(charge) && !over.includes(chargeStatusOf(charge))))
      return { result: 'already_paid' as const };
    for (const charge of all.filter(isOpen)) {
      const result = await this.remove({ id: charge.id });
      if (result === 'already_paid') return { result };
    }
    return { result: 'canceled' as const };
  }

  /** O estorno só entra depois do sandbox (511(7)); sem resposta, a RN05 alerta o Admin. */
  refundCharge(): Promise<{ result: 'requested' | 'refunded' }> {
    return this.unsupported('estorno');
  }

  async getCharge({ externalReference }: { externalReference: string }) {
    return toGatewayCharge(await this.byReference({ externalReference }));
  }

  async getPixCode({ gatewayPaymentId }: { gatewayPaymentId: string }) {
    const { payload, expiresAt } = await this.pixCode({ id: gatewayPaymentId });
    return { pixCopyPaste: payload, expiresAt };
  }

  /** A fila para depois de 15 falhas, e os eventos se perdem em 14 dias. */
  async interruptedWebhooks() {
    const body = await this.http.get({
      path: '/v3/webhooks',
      query: { limit: String(PAGE_SIZE), offset: '0' },
    });
    const { data, hasMore } = parse({ schema: webhooksSchema, body });
    if (hasMore) this.logger.warn('Mais de 100 webhooks na conta do Asaas: só os primeiros.');
    return data
      .filter((webhook) => webhook.enabled && webhook.interrupted)
      .map(({ id }) => ({ id }));
  }

  /** O filtro do Asaas é por dia; a janela pega o dia inteiro das duas pontas. */
  async listCharges({ from, to }: { from: Date; to: Date }): Promise<GatewayCharge[]> {
    const payments = await this.list({
      'dateCreated[ge]': localDate({ at: from, timezone: ASAAS_TIMEZONE }),
      'dateCreated[le]': localDate({ at: to, timezone: ASAAS_TIMEZONE }),
    });
    const groups = new Map<string, AsaasPayment[]>();
    for (const payment of payments) {
      // Sem referência, cada cobrança é um achado próprio da reconciliação.
      const key = payment.externalReference ? `ref:${payment.externalReference}` : payment.id;
      groups.set(key, [...(groups.get(key) ?? []), payment]);
    }
    return [...groups.values()]
      .map((group) => toGatewayCharge(group))
      .filter((charge) => charge !== null);
  }

  sendPixTransfer(): Promise<GatewayTransfer> {
    return this.unsupported('repasse');
  }

  getPixTransfer(): Promise<GatewayTransfer | null> {
    return this.unsupported('repasse');
  }

  verifyWebhook({
    headers,
    rawBody,
  }: {
    headers: Record<string, string | string[] | undefined>;
    rawBody: Buffer;
  }): WebhookVerification {
    return verifyAsaasWebhook({ headers, rawBody, webhookSecret: this.options.webhookSecret });
  }

  async testConnection() {
    await this.http.get({ path: '/v3/myAccount/status/' });
    return { ok: true };
  }

  private async findOrCreate(input: {
    customerId: string;
    externalReference: string;
    amountCents: number;
    dueAt: Date;
    description: string;
  }): Promise<AsaasPayment> {
    const lock = await this.options.chargeLock.acquire({ reference: input.externalReference });
    if (!lock) {
      this.logger.warn(`Cobrança ${input.externalReference} já está sendo criada.`);
      throw new GatewayUnavailableError();
    }
    // A partir do POST, a cobrança pode existir.
    let maybeCreated = false;
    try {
      const existing = await this.byReference({ externalReference: input.externalReference });
      const current = toGatewayCharge(existing);
      if (current) return existing.find(({ id }) => id === current.gatewayPaymentId)!;
      maybeCreated = true;
      try {
        const body = await this.http.post({
          path: '/v3/payments',
          body: {
            customer: input.customerId,
            billingType: 'PIX',
            value: centsToReais(input.amountCents),
            dueDate: localDate({ at: input.dueAt, timezone: ASAAS_TIMEZONE }),
            description: input.description,
            externalReference: input.externalReference,
          },
        });
        return parseAsaasPayment(body);
      } catch (error) {
        if (error instanceof AsaasRequestError) maybeCreated = false;
        throw error;
      }
    } finally {
      if (!maybeCreated) await lock.release();
    }
  }

  private async pixCode({ id }: { id: string }): Promise<{
    payload: string;
    expiresAt: Date | null;
  }> {
    const body = await this.http.get({ path: `/v3/payments/${encodeURIComponent(id)}/pixQrCode` });
    const { payload, expirationDate } = parse({ schema: pixQrCodeSchema, body });
    return { payload, expiresAt: brasiliaDateTime(expirationDate ?? null) };
  }

  private async remove({ id }: { id: string }): Promise<'canceled' | 'already_paid'> {
    try {
      const body = await this.http.delete({ path: `/v3/payments/${encodeURIComponent(id)}` });
      if (parse({ schema: deletedSchema, body }).deleted) return 'canceled';
    } catch (error) {
      if (!(error instanceof AsaasRequestError)) throw error;
    }
    // Não removeu: paga no meio do caminho, já removida, ou não se sabe.
    const status = chargeStatusOf(await this.byId({ id }));
    if (status === 'canceled') return 'canceled';
    if (status === 'pending' || status === 'overdue') throw new GatewayUnavailableError();
    return 'already_paid';
  }

  private async byId({ id }: { id: string }): Promise<AsaasPayment> {
    return parseAsaasPayment(
      await this.http.get({ path: `/v3/payments/${encodeURIComponent(id)}` }),
    );
  }

  private async byReference({
    externalReference,
  }: {
    externalReference: string;
  }): Promise<AsaasPayment[]> {
    const payments = await this.list({ externalReference });
    // Confere a referência: dinheiro não depende de o filtro ser exato.
    const own = payments.filter((payment) => payment.externalReference === externalReference);
    const alive = own.filter((payment) => chargeStatusOf(payment) !== 'canceled');
    if (alive.length > 1)
      this.logger.error(`Cobrança duplicada no Asaas para ${externalReference}: ${alive.length}.`);
    return own;
  }

  private async list(query: Record<string, string>): Promise<AsaasPayment[]> {
    const found = new Map<string, AsaasPayment>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const { data, hasMore } = parseAsaasPage(
        await this.http.get({
          path: '/v3/payments',
          query: { ...query, limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) },
        }),
      );
      for (const payment of data) found.set(payment.id, payment);
      if (!hasMore) return [...found.values()];
    }
    // Uma lista incompleta passaria por completa.
    throw new GatewayUnavailableError('A lista do Asaas não terminou.');
  }

  private unsupported(operation: string): Promise<never> {
    this.logger.error(`O Asaas ainda não atende ${operation} (decisão 511(7)).`);
    return Promise.reject(new GatewayUnavailableError());
  }
}

function isOpen(payment: AsaasPayment): boolean {
  const status = chargeStatusOf(payment);
  return status === 'pending' || status === 'overdue';
}

/** `AAAA-MM-DD HH:mm:ss`, no horário de Brasília (UTC−3, sem horário de verão). */
function brasiliaDateTime(value: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(`${value.replace(' ', 'T')}-03:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** As 24 h são do Kore; o código que vence antes (conta sem chave Pix) manda. */
function earliest({ dueAt, expiresAt }: { dueAt: Date; expiresAt: Date | null }): Date {
  return expiresAt && expiresAt.getTime() < dueAt.getTime() ? expiresAt : dueAt;
}
