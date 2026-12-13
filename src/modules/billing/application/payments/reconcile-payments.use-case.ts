import { Inject, Injectable, Logger } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import {
  type GatewayCharge,
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import {
  PAYMENT_LEDGER,
  type PaymentLedger,
} from '@/modules/billing/application/ports/payment-ledger.port';
import {
  REFUND_QUEUE,
  type RefundQueue,
} from '@/modules/billing/application/ports/refund-queue.port';
import {
  PAYMENT_RECONCILIATION_READER,
  type PaymentReconciliationReader,
  type ReconcilingPayment,
} from '@/modules/billing/application/ports/payment-reconciliation.reader.port';
import {
  RECONCILIATION_PROGRESS,
  type ReconciliationProgress,
} from '@/modules/billing/application/ports/reconciliation-progress.port';
import {
  LATE_INSTALLMENT_ENTITY,
  lateInstallmentEntityId,
  lateInstallments,
} from '@/modules/billing/domain/payments/payment-installments';
import {
  previousDay,
  reconciliationMonthDays,
} from '@/modules/billing/domain/payments/reconciliation-days';
import { countGatewayFailure, type GatewayRound } from '../gateway-outage';
import { type SyncResult, SyncPaymentWithGateway } from './sync-payment.use-case';

const logger = new Logger('PaymentReconciliation');

/** Só os pendentes com mais de 5 minutos: o pedido em curso ainda está nos passos da RN03. */
export const PENDING_STALE_AFTER_MS = 5 * 60_000;
/** O Pix vale 24 horas (decisão 41): o vencimento do pendente sem o passo 3. */
const PIX_VALIDITY_MS = 24 * 60 * 60_000;
/** A lista do gateway: as últimas 48 h, com folga sobre a rodada diária anterior. */
export const GATEWAY_LIST_WINDOW_MS = 48 * 60 * 60_000;
/** O Pix retido em análise leva até 72 h no Asaas, contadas de um pagamento feito até o vencimento. */
export const REVIEW_STALE_AFTER_MS = PIX_VALIDITY_MS + 72 * 60 * 60_000;
const BATCH = 200;
/**
 * O estorno que o gateway aceitou e não concluiu em 7 dias vira alerta (a
 * sugestão do Crivo no PR 5a): sem ele, a diária só vê a cobrança confirmada.
 */
export const REFUND_STALE_AFTER_MS = 7 * 24 * 60 * 60_000;

/** O que uma rodada fez, para o log do job. */
export interface ReconciliationTally extends GatewayRound {
  checked: number;
  changed: number;
  alerts: number;
  errors: number;
  /** Na diária: alguma consulta ao gateway, a lista ou um pagamento, deu certo. */
  answered?: boolean;
}

/** Os resultados que a reconciliação não resolve num pagamento já pago (RN11). */
const UNRESOLVED: SyncResult[] = ['unchanged', 'not_handled', 'no_payment'];

/**
 * A reconciliação (Publicar e pagar RN11; decisão 231, rec. 16 e B2-8). Corrige
 * pelo mesmo caminho do webhook: consulta a cobrança pela porta, fora de
 * transação (RN19), e aplica o estado pelo SyncPaymentWithGateway. Uma falha
 * num pagamento não para a rodada: ele volta na próxima.
 *
 * - `pending` (a cada 10 minutos): os pendentes com mais de 5 minutos,
 *   inclusive os sem id do gateway, pela referência. Sem cobrança no gateway,
 *   o pendente vira `canceled` (o pedido caiu entre os passos 1 e 2). O Pix
 *   vencido é consultado antes de cancelar: pago, aplica; senão, cancela no
 *   gateway e passa a `canceled`, com o e-mail "O código Pix venceu".
 *   O Pix sem o copia e cola o recebe, com ou sem o id gravado (RN03, passo 3).
 *   Também repõe na fila o estorno pedido que nunca tentou (RN04).
 * - `settled` e `gatewayList` (às 4h): os `paid`, `refund_requested` e
 *   `disputed`, e a lista das cobranças do gateway nas últimas 48 h, com
 *   `Alert` para a cobrança sem `Payment` e para a confirmação que chegou a um
 *   `Payment` cancelado ou recusado sem o webhook. A diferença que não se
 *   resolve vira o `Alert` `webhook_failure`, como o estorno pedido há mais de
 *   7 dias que o gateway ainda não fez. O pago que passou a ter mais dinheiro no
 *   gateway do que o gravado vira `gateway_amount_mismatch` (RN09).
 * - `webhooks` (a cada 10 minutos): a fila de webhooks parada vira alerta.
 *
 * A cota do gateway, ou cinco consultas seguidas sem resposta, param a rodada e
 * abrem um alerta (decisão 515(3)). A diária em que nenhuma consulta deu certo
 * também não conta, mesmo com poucos pagamentos (519(2)). A seguinte continua de
 * onde parou, dá a volta e inclui os dias que faltaram.
 */
@Injectable()
export class ReconcilePayments {
  constructor(
    @Inject(PAYMENT_RECONCILIATION_READER) private readonly payments: PaymentReconciliationReader,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(PAYMENT_LEDGER) private readonly ledger: PaymentLedger,
    private readonly transaction: BackofficeTransaction,
    private readonly sync: SyncPaymentWithGateway,
    @Inject(REFUND_QUEUE) private readonly refunds: RefundQueue,
    @Inject(RECONCILIATION_PROGRESS) private readonly progress: ReconciliationProgress,
  ) {}

  /** A rodada de 10 minutos. */
  async pending({
    now,
    weddingId,
  }: {
    now: Date;
    weddingId?: string;
  }): Promise<ReconciliationTally> {
    const tally = emptyTally();
    const stale = await this.payments.stalePending({
      createdBefore: new Date(now.getTime() - PENDING_STALE_AFTER_MS),
      weddingId,
      limit: BATCH * 5,
    });
    for (const payment of stale) {
      tally.checked++;
      await this.guarded(tally, payment.id, async () => {
        const result = await this.reconcilePending({ tally, payment, now });
        if (result !== 'unchanged') tally.changed++;
      });
      if (tally.stopped) {
        await this.stoppedAlert({ round: 'pending', tally });
        break;
      }
    }
    // O estorno pedido que não entrou na fila (Pagamentos e arrependimento
    // RN04): volta como a 1ª tentativa; o id fixo do job não duplica.
    const refunds = await this.payments.refundsNeverAttempted({
      requestedBefore: new Date(now.getTime() - PENDING_STALE_AFTER_MS),
      weddingId,
      limit: BATCH,
    });
    for (const refund of refunds) {
      tally.checked++;
      await this.guarded(tally, refund.id, async () => {
        await this.refunds.enqueue({ paymentId: refund.id, attempt: 1, delayMs: 0 });
        tally.changed++;
      });
    }
    return tally;
  }

  /** A fila de webhooks parada (RN09): os eventos se acumulam e depois se perdem. */
  async webhooks(): Promise<ReconciliationTally> {
    const tally = emptyTally();
    await this.guarded(tally, 'webhooks', async () => {
      for (const { id } of await this.gateway.interruptedWebhooks()) {
        tally.checked++;
        await this.transaction.run(() =>
          this.ledger.openAlert({
            type: 'webhook_failure',
            weddingId: null,
            entityType: 'gateway_webhook',
            entityId: id,
            data: { reason: 'webhook_interrupted' },
          }),
        );
        tally.alerts++;
      }
    });
    return tally;
  }

  /**
   * A rodada diária: a lista do gateway, de poucas chamadas, e depois os pagos,
   * uma chamada cada. Com a rodada já parada nos repasses, não chama o gateway: só
   * guarda que o dia faltou e alerta.
   */
  async daily({
    now,
    gatewayStopped = false,
  }: {
    now: Date;
    gatewayStopped?: boolean;
  }): Promise<ReconciliationTally> {
    const today = localDate({ at: now, timezone: DEFAULT_TIMEZONE });
    const state = await this.progress.load();
    const completedDay = state?.completedDay ?? previousDay(today);
    const tally = emptyTally();
    if (gatewayStopped) tally.stopped = true;
    else
      await this.guarded(tally, 'lista', async () => {
        add(tally, await this.gatewayList({ now }));
      });

    const start = state?.afterId ?? null;
    let afterId = start;
    if (!tally.stopped) {
      const settled = await this.settled({
        now,
        afterId: start,
        monthDays: reconciliationMonthDays({ completedDay, today }),
        unanswered: tally.unanswered,
      });
      add(tally, settled);
      afterId = settled.afterId;
    }
    // Basta uma consulta certa, e a lista conta: um pagamento que falha sempre não
    // prende a conciliação (decisão 519(2)).
    if (tally.stopped || !tally.answered) {
      await this.progress.save({ completedDay, afterId: tally.answered ? afterId : start });
      await this.stoppedAlert({ round: 'daily', tally });
    } else await this.progress.save({ completedDay: today, afterId: null });
    return tally;
  }

  /**
   * Os `paid`, `refund_requested` e `disputed`: o gateway ainda diz o mesmo?
   * Começa depois de `afterId` e dá a volta até ele; devolve o último conferido
   * antes das falhas que pararam a rodada, para elas voltarem primeiro.
   */
  async settled({
    now,
    weddingId,
    afterId: start = null,
    monthDays = [],
    unanswered,
  }: {
    now: Date;
    weddingId?: string;
    afterId?: string | null;
    /** Os dias do mês cujos pagos antigos entram (decisão 515(2)). */
    monthDays?: number[];
    /** As falhas seguidas com que a rodada chega aqui. */
    unanswered?: number;
  }): Promise<ReconciliationTally & { afterId: string | null }> {
    const tally: ReconciliationTally = { ...emptyTally(), unanswered };
    let last = start;
    let beforeFailures = start;
    const stretches = start
      ? [
          { afterId: start, untilId: null },
          { afterId: null, untilId: start },
        ]
      : [{ afterId: null, untilId: null }];
    for (const stretch of stretches) {
      let afterId: string | null = stretch.afterId;
      for (;;) {
        const page = await this.payments.settled({
          now,
          monthDays,
          afterId,
          untilId: stretch.untilId,
          weddingId,
          limit: BATCH,
        });
        for (const payment of page) {
          await this.reconcileSettled({ tally, payment, now });
          if (tally.stopped) return { ...tally, afterId: beforeFailures };
          last = payment.id;
          if (!tally.unanswered) beforeFailures = last;
        }
        if (page.length < BATCH) break;
        afterId = page[page.length - 1].id;
      }
    }
    return { ...tally, afterId: last };
  }

  private async reconcileSettled({
    tally,
    payment,
    now,
  }: {
    tally: ReconciliationTally;
    payment: ReconcilingPayment;
    now: Date;
  }): Promise<void> {
    tally.checked++;
    await this.guarded(tally, payment.id, async () => {
      const charge = await this.gateway.getCharge({ externalReference: payment.id });
      tally.answered = true;
      if (!charge) {
        await this.alert(tally, payment, {
          reason: 'charge_not_found',
          paymentStatus: payment.status,
        });
        return;
      }
      const result = await this.sync.execute({ paymentId: payment.id, charge, now });
      // O estorno recusado segue o fluxo do estorno (RN05), que já alerta.
      const refundFlow = payment.status === 'refund_requested' && charge.status === 'refund_failed';
      if (UNRESOLVED.includes(result) && !refundFlow) {
        await this.alert(tally, payment, {
          reason: 'state_mismatch',
          paymentStatus: payment.status,
          gatewayStatus: charge.status,
        });
      } else if (result !== 'already_confirmed' && result !== 'dispute_open' && !refundFlow)
        tally.changed++;
      else if (refundStuck({ payment, now })) {
        // Pagamentos e arrependimento RN05: o estorno pedido e nunca concluído.
        await this.alert(tally, payment, {
          reason: 'refund_not_concluded',
          paymentStatus: payment.status,
          gatewayStatus: charge.status,
          refundRequestedAt: payment.refundRequestedAt?.toISOString() ?? null,
        });
      } else if (payment.status === 'paid') {
        await this.overcharged({ tally, payment, charge });
        // O que o gateway disse já basta para não travar o pagamento em dia.
        if (lateInstallments({ installments: charge.installments, now }).length > 0)
          await this.lateAlerts({ tally, payment, now });
      }
    });
  }

  /**
   * Uma segunda cobrança da mesma referência paga depois da confirmação: o
   * gateway passa a somar mais do que o gravado (RN09). Só alerta.
   */
  private async overcharged({
    tally,
    payment,
    charge,
  }: {
    tally: ReconciliationTally;
    payment: ReconcilingPayment;
    charge: GatewayCharge;
  }): Promise<void> {
    const { gatewayChargedCents: recorded } = payment;
    const { chargedCents } = charge;
    if (recorded === null || chargedCents === null || chargedCents <= recorded) return;
    await this.transaction.run(() =>
      this.ledger.openAlert({
        type: 'gateway_amount_mismatch',
        weddingId: payment.weddingId,
        entityType: 'payment',
        entityId: payment.id,
        data: {
          shortCode: payment.shortCode,
          chargedCents,
          amountCents: payment.amountCents,
          applied: true,
        },
      }),
    );
    tally.alerts++;
  }

  /**
   * A lista das cobranças do gateway (B2-8): a cobrança sem `Payment` abre o
   * alerta; a confirmada cujo `Payment` está cancelado ou recusado passa pelo
   * mesmo caminho do webhook (vira pagamento sem destino, RN08). Os pendentes
   * ficam com a rodada de 10 minutos, e os pagos, com `settled`.
   */
  async gatewayList({
    now,
    weddingId,
  }: {
    now: Date;
    /**
     * Recorta a rodada às cobranças de um casamento (o teste: o kore_test é
     * compartilhado). Sem casamento, a cobrança sem Payment fica fora.
     */
    weddingId?: string;
  }): Promise<ReconciliationTally> {
    const tally = emptyTally();
    const charges = await this.gateway.listCharges({
      from: new Date(now.getTime() - GATEWAY_LIST_WINDOW_MS),
      to: now,
    });
    tally.answered = true;
    const known = new Map(
      (
        await this.payments.byReferences({
          references: charges.map((charge) => charge.externalReference),
        })
      ).map((payment) => [payment.id, payment]),
    );
    for (const charge of charges) {
      const payment = known.get(charge.externalReference);
      if (weddingId && payment?.weddingId !== weddingId) continue;
      tally.checked++;
      if (!payment) {
        await this.guarded(tally, charge.gatewayPaymentId, () =>
          this.unknownChargeAlert(tally, charge),
        );
        continue;
      }
      if (charge.status !== 'confirmed' || !['canceled', 'failed'].includes(payment.status))
        continue;
      await this.guarded(tally, payment.id, async () => {
        const result = await this.sync.execute({ paymentId: payment.id, charge, now });
        if (result !== 'unchanged') tally.changed++;
      });
    }
    return tally;
  }

  private async reconcilePending({
    tally,
    payment,
    now,
  }: {
    tally: ReconciliationTally;
    payment: ReconcilingPayment;
    now: Date;
  }): Promise<SyncResult> {
    let charge = await this.gateway.getCharge({ externalReference: payment.id });
    if (!charge) return this.sync.cancelWithoutCharge({ paymentId: payment.id, now });
    if (unresolvedReview({ charge, payment, now })) {
      await this.alert(tally, payment, {
        reason: 'state_mismatch',
        paymentStatus: payment.status,
        gatewayStatus: charge.status,
      });
      return this.sync.execute({ paymentId: payment.id, charge, now });
    }
    const waiting = charge.status === 'pending' || charge.status === 'overdue';
    const expired = pixExpired({ payment, now });
    if (waiting && !expired && payment.method === 'pix' && !payment.pixCopyPaste)
      await this.recoverPixCode({ tally, payment, charge });
    if (!waiting || !expired) return this.sync.execute({ paymentId: payment.id, charge, now });

    // Pix vencido e não pago na consulta: cancela no gateway e aplica o que ele diz depois.
    const before = charge;
    const { result } = await this.gateway.cancelCharge({
      gatewayPaymentId: charge.gatewayPaymentId,
    });
    charge = await this.gateway.getCharge({ externalReference: payment.id });
    if (!charge) {
      if (result !== 'canceled') return 'unchanged';
      // Removida, ela pode sumir da consulta do gateway.
      charge = { ...before, status: 'canceled' };
    }
    return this.sync.execute({ paymentId: payment.id, charge, now, cancelReason: 'pix_expired' });
  }

  /** RN03, passo 3: a cobrança saiu, mas o copia e cola não ficou gravado. */
  private async recoverPixCode({
    tally,
    payment,
    charge,
  }: {
    tally: ReconciliationTally;
    payment: ReconcilingPayment;
    charge: GatewayCharge;
  }): Promise<void> {
    const { gatewayPaymentId } = charge;
    const code = await this.gateway.getPixCode({ gatewayPaymentId });
    if (!code) return;
    // O código que vence antes das 24 h manda, como na criação.
    const due = payment.dueAt?.getTime() ?? payment.createdAt.getTime() + PIX_VALIDITY_MS;
    const dueAt = new Date(Math.min(due, code.expiresAt?.getTime() ?? due));
    const recorded = await this.transaction.run(() =>
      this.ledger.recordPixCode({
        paymentId: payment.id,
        gatewayPaymentId,
        pixCopyPaste: code.pixCopyPaste,
        dueAt,
      }),
    );
    if (recorded) tally.changed++;
  }

  /** A rodada parou, ou nenhuma consulta deu certo: um alerta aberto por vez (515(3) e 519(2)). */
  private async stoppedAlert({
    round,
    tally,
  }: {
    round: 'pending' | 'daily';
    tally: ReconciliationTally;
  }): Promise<void> {
    logger.error(
      `Gateway sem cota ou sem resposta: rodada incompleta, ${tally.checked} consultados.`,
    );
    await this.transaction.run(() =>
      this.ledger.openAlert({
        type: 'webhook_failure',
        weddingId: null,
        entityType: 'gateway_reconciliation',
        entityId: this.gateway.name,
        data: { reason: 'reconciliation_incomplete', round, checked: tally.checked },
      }),
    );
    tally.alerts++;
  }

  private async alert(
    tally: ReconciliationTally,
    payment: ReconcilingPayment,
    data: Record<string, unknown>,
  ): Promise<void> {
    await this.transaction.run(() =>
      this.ledger.openAlert({
        type: 'webhook_failure',
        weddingId: payment.weddingId,
        entityType: 'payment',
        entityId: payment.id,
        data,
      }),
    );
    tally.alerts++;
  }

  /**
   * A parcela que passa 5 dias da previsão sem entrar, um alerta por parcela (decisões 524(6) e
   * 527). Com o pagamento travado e as parcelas já gravadas: a que entra junto não abre alerta.
   */
  private async lateAlerts({
    tally,
    payment,
    now,
  }: {
    tally: ReconciliationTally;
    payment: ReconcilingPayment;
    now: Date;
  }): Promise<void> {
    await this.transaction.run(async () => {
      const locked = await this.ledger.lock({ paymentId: payment.id });
      if (locked?.payment.status !== 'paid') return;
      const installments = await this.ledger.installments({ paymentId: payment.id });
      for (const late of lateInstallments({ installments, now })) {
        await this.ledger.openAlert({
          type: 'installment_late',
          weddingId: payment.weddingId,
          entityType: LATE_INSTALLMENT_ENTITY,
          entityId: lateInstallmentEntityId({ paymentId: payment.id, number: late.number }),
          data: {
            paymentId: payment.id,
            shortCode: payment.shortCode,
            installment: late.number,
            installments: locked.payment.installments,
            expectedOn: localDate({ at: late.expectedAt, timezone: DEFAULT_TIMEZONE }),
          },
        });
        tally.alerts++;
      }
    });
  }

  private async unknownChargeAlert(tally: ReconciliationTally, charge: GatewayCharge) {
    await this.transaction.run(() =>
      this.ledger.openAlert({
        type: 'webhook_failure',
        weddingId: null,
        entityType: 'gateway_charge',
        entityId: charge.gatewayPaymentId,
        data: {
          reason: 'charge_without_payment',
          externalReference: charge.externalReference,
          gatewayStatus: charge.status,
          chargedCents: charge.chargedCents,
        },
      }),
    );
    tally.alerts++;
  }

  private async guarded(
    tally: ReconciliationTally,
    id: string,
    work: () => Promise<void>,
  ): Promise<void> {
    try {
      await work();
      tally.unanswered = undefined;
    } catch (error) {
      tally.errors++;
      countGatewayFailure({ round: tally, error });
      // O nome e o começo da mensagem (sem dado pessoal: ids e códigos do banco).
      const { name, message } = error as Error;
      logger.warn(`Reconciliação de ${id} falhou: ${name}: ${String(message).slice(0, 300)}`);
    }
  }
}

function emptyTally(): ReconciliationTally {
  return { checked: 0, changed: 0, alerts: 0, errors: 0 };
}

function add(total: ReconciliationTally, part: ReconciliationTally): void {
  total.checked += part.checked;
  total.changed += part.changed;
  total.alerts += part.alerts;
  total.errors += part.errors;
  total.unanswered = part.unanswered;
  if (part.stopped) total.stopped = true;
  if (part.answered) total.answered = true;
}

/** O Pix venceu? Sem o passo 3 da RN03, o vencimento conta da criação. */
function pixExpired({ payment, now }: { payment: ReconcilingPayment; now: Date }): boolean {
  if (payment.method !== 'pix') return false;
  const dueAt = payment.dueAt ?? new Date(payment.createdAt.getTime() + PIX_VALIDITY_MS);
  return dueAt.getTime() <= now.getTime();
}

/** Um estado que ninguém resolve sozinho: o desconhecido, ou a análise que passou do prazo. */
function unresolvedReview({
  charge,
  payment,
  now,
}: {
  charge: GatewayCharge;
  payment: ReconcilingPayment;
  now: Date;
}): boolean {
  if (charge.status === 'unknown') return true;
  return (
    charge.status === 'under_review' &&
    now.getTime() - payment.createdAt.getTime() > REVIEW_STALE_AFTER_MS
  );
}

/** O estorno pedido há mais de 7 dias, sem desistência registrada, que o gateway ainda não fez. */
function refundStuck({ payment, now }: { payment: ReconcilingPayment; now: Date }): boolean {
  return (
    payment.status === 'refund_requested' &&
    payment.refundFailedAt === null &&
    payment.refundRequestedAt !== null &&
    now.getTime() - payment.refundRequestedAt.getTime() > REFUND_STALE_AFTER_MS
  );
}
