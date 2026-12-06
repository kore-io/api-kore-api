import type { Prisma } from '@/generated/prisma/client';
import { monthsCovered, priceQuote } from '@/modules/billing/domain/payments/pricing';
import { newCommission } from '@/modules/billing/domain/payouts/commission';
import { maskPixKey, normalizePixKey } from '@/modules/referral/domain/payout-data';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import {
  SAMPLE_ADJUSTMENT,
  SAMPLE_PAYMENTS,
  SAMPLE_PAYOUT_TAX_IDS,
  SAMPLE_PAYOUTS,
  SAMPLE_PIX_KEYS,
  type SamplePayment,
} from './sample-commerce';
import type { SeedCrypto } from './seed-crypto';

type Tx = Prisma.TransactionClient;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TAX_ID_CONTEXT = { table: 'referrers', column: 'tax_id_encrypted' };
const PIX_KEY_CONTEXT = { table: 'referrer_pix_keys', column: 'key_encrypted' };
/** A taxa do gateway nos pagamentos de exemplo (só para o líquido não ficar vazio). */
const GATEWAY_FEE_PERCENT = 4;

const ago = ({ now, days }: { now: Date; days: number }) => new Date(now.getTime() - days * DAY_MS);

/**
 * Pagamentos, comissões, repasses, CPF e chave Pix para receber e alertas de
 * exemplo (DoD da F3, decisão 440(2)). Idempotente: apaga o que ele mesmo gravou
 * (pelas chaves naturais) e grava de novo, com as datas relativas ao dia em que
 * roda (decisões 290 e 442), junto com o ciclo de vida dos casamentos. O CPF só é
 * regravado se mudar.
 */
export async function upsertCommerce({
  tx,
  users,
  weddings,
  crypto,
  now,
}: {
  tx: Tx;
  users: Map<string, string>;
  weddings: Map<string, string>;
  crypto: SeedCrypto;
  now: Date;
}): Promise<void> {
  const referrerOf = async (account: string) => {
    const userId = users.get(account);
    if (!userId) throw new Error(`Conta de exemplo desconhecida: ${account}`);
    return tx.referrer.findUniqueOrThrow({
      where: { userId },
      select: { id: true, ratePercent: true, status: true, taxIdHash: true },
    });
  };
  const juliana = await referrerOf('juliana');
  const lucas = await referrerOf('lucas');
  const adminUserId = users.get('renata');
  if (!adminUserId) throw new Error('Conta de exemplo desconhecida: renata');

  await clearCommerce({ tx, crypto, referrerIds: { juliana: juliana.id, lucas: lucas.id } });

  const taxIdHashes = new Map<string, string>();
  for (const [key, referrer] of [
    ['juliana', juliana],
    ['lucas', lucas],
  ] as const) {
    const { taxId } = SAMPLE_PAYOUT_TAX_IDS[key];
    const digest = crypto.taxIdHasher.digest({ taxId });
    taxIdHashes.set(key, digest.hash);
    if (referrer.taxIdHash === digest.hash) continue;
    await tx.referrer.update({
      where: { id: referrer.id },
      data: {
        taxIdType: 'cpf',
        taxIdEncrypted: await crypto.cipher.encrypt({ plaintext: taxId, context: TAX_ID_CONTEXT }),
        taxIdHash: digest.hash,
        taxIdHashVersion: digest.version,
      },
    });
  }
  const julianaTaxIdHash = taxIdHashes.get('juliana') ?? null;

  const activePixKeys = await upsertPixKeys({
    tx,
    crypto,
    now,
    referrerIds: { juliana: juliana.id, lucas: lucas.id },
  });

  const settings = await tx.referralSettings.findFirstOrThrow({
    select: { referralDiscountPercent: true, commissionHoldDays: true },
  });
  const commissionIds = new Map<string, string>();
  for (const sample of SAMPLE_PAYMENTS) {
    const weddingId = weddings.get(sample.weddingSlug);
    if (!weddingId) throw new Error(`Casamento de exemplo desconhecido: ${sample.weddingSlug}`);
    const commissionId = await upsertPayment({
      tx,
      sample,
      weddingId,
      referrer: { id: juliana.id, ratePercent: juliana.ratePercent, status: juliana.status },
      referrerTaxIdHash: julianaTaxIdHash,
      settings,
      crypto,
      now,
    });
    if (commissionId) commissionIds.set(sample.idempotencyKey, commissionId);
  }

  const commissionOf = (commission: SamplePayment['commission']): string => {
    const sample = SAMPLE_PAYMENTS.find((payment) => payment.commission === commission);
    const id = sample && commissionIds.get(sample.idempotencyKey);
    if (!id) throw new Error(`Comissão de exemplo sem pagamento: ${commission}`);
    return id;
  };
  const julianaKey = activePixKeys.get('juliana');
  if (!julianaKey) throw new Error('A chave Pix de exemplo de Juliana não foi gravada.');

  await upsertPaidPayout({
    tx,
    referrerId: juliana.id,
    pixKey: julianaKey,
    commissionId: commissionOf('in_paid_payout'),
    adminUserId,
    now,
  });
  const adjustmentId = await upsertRequestedPayout({
    tx,
    referrerId: juliana.id,
    pixKey: julianaKey,
    commissionId: commissionOf('in_open_payout'),
    adminUserId,
    now,
  });

  await upsertAlert({
    tx,
    type: 'pix_key_churn',
    entityType: 'referrer',
    entityId: lucas.id,
    data: { changes: 3 },
    now,
  });
  await upsertAlert({
    tx,
    type: 'manual_adjustment',
    entityType: 'commission_adjustment',
    entityId: adjustmentId,
    data: { referrerId: juliana.id, amountCents: SAMPLE_ADJUSTMENT.amountCents, adminUserId },
    now,
  });
}

/**
 * Apaga o que o seed gravou da cobrança e do repasse, para gravar de novo com as
 * datas relativas ao dia (decisão 442): o pagamento, a comissão, o repasse, o ajuste,
 * a chave Pix e os alertas de exemplo, achados pelas chaves naturais (a
 * Idempotency-Key, o HMAC da chave, a nota do ajuste). Nada que não seja do seed.
 */
async function clearCommerce({
  tx,
  crypto,
  referrerIds,
}: {
  tx: Tx;
  crypto: SeedCrypto;
  referrerIds: Record<'juliana' | 'lucas', string>;
}): Promise<void> {
  const payments = await tx.payment.findMany({
    where: { idempotencyKey: { in: SAMPLE_PAYMENTS.map(({ idempotencyKey }) => idempotencyKey) } },
    select: { id: true },
  });
  const adjustments = await tx.commissionAdjustment.findMany({
    where: { referrerId: referrerIds.juliana, reason: 'manual', note: SAMPLE_ADJUSTMENT.note },
    select: { id: true },
  });
  await tx.alert.deleteMany({
    where: {
      OR: [
        { type: 'pix_key_churn', entityType: 'referrer', entityId: referrerIds.lucas },
        {
          type: 'manual_adjustment',
          entityType: 'commission_adjustment',
          entityId: { in: adjustments.map(({ id }) => id) },
        },
      ],
    },
  });
  await tx.commissionAdjustment.deleteMany({
    where: { id: { in: adjustments.map(({ id }) => id) } },
  });
  await tx.commission.deleteMany({ where: { paymentId: { in: payments.map(({ id }) => id) } } });
  await tx.payout.deleteMany({
    where: {
      referrerId: referrerIds.juliana,
      idempotencyKey: {
        in: [SAMPLE_PAYOUTS.paid.idempotencyKey, SAMPLE_PAYOUTS.requested.idempotencyKey],
      },
    },
  });
  await tx.payment.deleteMany({ where: { id: { in: payments.map(({ id }) => id) } } });
  for (const sample of SAMPLE_PIX_KEYS) {
    const normalized = normalizePixKey({ type: sample.keyType, value: sample.key });
    if (!normalized) continue;
    await tx.referrerPixKey.deleteMany({
      where: {
        referrerId: referrerIds[sample.referrer],
        keyHash: crypto.pixKeyHasher.digest({ type: sample.keyType, key: normalized }),
      },
    });
  }
}

/** As chaves Pix de exemplo (Repasse RN03): só a máscara é legível; a ativa de cada um sai no mapa. */
async function upsertPixKeys({
  tx,
  crypto,
  now,
  referrerIds,
}: {
  tx: Tx;
  crypto: SeedCrypto;
  now: Date;
  referrerIds: Record<'juliana' | 'lucas', string>;
}): Promise<Map<string, { id: string; masked: string }>> {
  const active = new Map<string, { id: string; masked: string }>();
  for (const sample of SAMPLE_PIX_KEYS) {
    const referrerId = referrerIds[sample.referrer];
    const normalized = normalizePixKey({ type: sample.keyType, value: sample.key });
    if (!normalized) throw new Error(`Chave Pix de exemplo inválida: ${sample.key}`);
    const keyHash = crypto.pixKeyHasher.digest({ type: sample.keyType, key: normalized });
    const keyMasked = maskPixKey({ type: sample.keyType, value: normalized });
    const existing = await tx.referrerPixKey.findFirst({
      where: { referrerId, keyHash },
      select: { id: true },
    });
    let id = existing?.id;
    if (!id) {
      const confirmedAt = new Date(now.getTime() - sample.confirmedHoursAgo * HOUR_MS);
      // A primeira chave vale na hora; a troca, 48 h depois da confirmação (Repasse RN03).
      const isChange = sample.status !== 'active';
      const activeFrom = isChange ? new Date(confirmedAt.getTime() + 48 * HOUR_MS) : confirmedAt;
      id = (
        await tx.referrerPixKey.create({
          data: {
            id: uuidV7({ now: confirmedAt.getTime() }),
            referrerId,
            keyType: sample.keyType,
            keyEncrypted: await crypto.cipher.encrypt({
              plaintext: normalized,
              context: PIX_KEY_CONTEXT,
            }),
            keyHash,
            keyMasked,
            status: sample.status,
            confirmedAt,
            activeFrom,
            canceledAt:
              sample.status === 'canceled' ? new Date(confirmedAt.getTime() + HOUR_MS) : null,
          },
          select: { id: true },
        })
      ).id;
    }
    if (sample.status === 'active') active.set(sample.referrer, { id, masked: keyMasked });
  }
  return active;
}

const addDaysTo = ({ date, days }: { date: Date; days: number }) =>
  new Date(date.getTime() + days * DAY_MS);

/**
 * Um pagamento confirmado da publicação e a comissão que nasce com ele, pelas
 * mesmas contas da cotação e da regra de comissão (Preço e cotação RN01;
 * Comissões RN01 a RN04). Devolve o id da comissão (nulo se não nasceu).
 */
async function upsertPayment({
  tx,
  sample,
  weddingId,
  referrer,
  referrerTaxIdHash,
  settings,
  crypto,
  now,
}: {
  tx: Tx;
  sample: SamplePayment;
  weddingId: string;
  referrer: { id: string; ratePercent: number; status: 'active' | 'blocked' | 'inactive' };
  referrerTaxIdHash: string | null;
  settings: { referralDiscountPercent: number; commissionHoldDays: number };
  crypto: SeedCrypto;
  now: Date;
}): Promise<string | null> {
  const existing = await tx.payment.findFirst({
    where: { weddingId, idempotencyKey: sample.idempotencyKey },
    select: { id: true, commission: { select: { id: true } } },
  });
  if (existing) return existing.commission?.id ?? null;

  // A data de saída do ar do casamento é o fim do período pago, e os meses saem dela,
  // como na cotação (Publicar e pagar; Preço e cotação RN01).
  const paidAt = ago({ now, days: sample.paidDaysAgo });
  const periodStart = localDate({ at: paidAt, timezone: 'America/Sao_Paulo' });
  const { endDate } = await tx.wedding.findUniqueOrThrow({
    where: { id: weddingId },
    select: { endDate: true },
  });
  if (!endDate)
    throw new Error(`O casamento de exemplo ${sample.weddingSlug} não tem data de saída do ar.`);
  const periodEnd = endDate.toISOString().slice(0, 10);
  const months = monthsCovered({ start: periodStart, endDate: periodEnd });
  const lines = priceQuote({
    kind: 'publication',
    monthsCovered: months,
    method: sample.method,
    installments: sample.installments,
    referralDiscountPercent: settings.referralDiscountPercent,
  });
  const payer = crypto.taxIdHasher.digest({ taxId: sample.payerTaxId });
  const fee = Math.round((lines.totalCents * GATEWAY_FEE_PERCENT) / 100);
  const paymentId = uuidV7({ now: paidAt.getTime() });
  const seq = SAMPLE_PAYMENTS.indexOf(sample) + 1;
  await tx.payment.create({
    data: {
      id: paymentId,
      createdAt: paidAt,
      weddingId,
      kind: 'publication',
      status: 'paid',
      method: sample.method,
      installments: lines.installments,
      priceVersion: lines.priceVersion,
      periodStart: new Date(`${periodStart}T00:00:00Z`),
      periodEnd: endDate,
      monthsCovered: lines.monthsCovered,
      activationListCents: lines.activationListCents,
      monthlyListCents: lines.monthlyListCents,
      capDiscountCents: lines.capDiscountCents,
      referralDiscountCents: lines.referralDiscountCents,
      pixDiscountCents: lines.pixDiscountCents,
      installmentInterestCents: lines.installmentInterestCents,
      amountCents: lines.totalCents,
      gatewayChargedCents: lines.totalCents,
      gatewayFeeCents: fee,
      netCents: lines.totalCents - fee,
      gateway: 'local',
      externalReference: paymentId,
      gatewayPaymentId: `seed-payment-${seq}`,
      cardLast4: sample.cardLast4,
      payerName: sample.payerName,
      payerTaxIdHash: payer.hash,
      payerTaxIdHashVersion: payer.version,
      payerTaxIdLast4: payer.last4,
      idempotencyKey: sample.idempotencyKey,
      requestHash: `seed-${seq}`,
      paidAt,
      appliedAt: paidAt,
    },
  });

  const commission = newCommission({
    amountCents: lines.totalCents,
    installmentInterestCents: lines.installmentInterestCents,
    ratePercent: referrer.ratePercent,
    referrerStatus: referrer.status,
    referrerTaxIdHash,
    payerTaxIdHash: payer.hash,
  });
  if (commission.kind === 'none') return null;
  const availableAt = addDaysTo({ date: paidAt, days: settings.commissionHoldDays });
  const status =
    commission.status === 'blocked' ? 'blocked' : availableAt <= now ? 'available' : 'pending';
  const expectsFuture = sample.commission === 'pending';
  if ((status === 'pending') !== expectsFuture && commission.status !== 'blocked')
    throw new Error(
      `A comissão de exemplo "${sample.commission}" não bate com o prazo de liberação de ${settings.commissionHoldDays} dias.`,
    );
  const created = await tx.commission.create({
    data: {
      id: uuidV7({ now: paidAt.getTime() }),
      createdAt: paidAt,
      referrerId: referrer.id,
      weddingId,
      paymentId,
      baseAmountCents: commission.baseAmountCents,
      ratePercent: referrer.ratePercent,
      amountCents: commission.amountCents,
      status,
      blockReason: commission.blockReason,
      availableAt,
    },
    select: { id: true },
  });
  return created.id;
}

/** O repasse já pago de Juliana: a comissão de Ana e Marcos, pelo Pix de saída e com o Admin que o pagou. */
async function upsertPaidPayout({
  tx,
  referrerId,
  pixKey,
  commissionId,
  adminUserId,
  now,
}: {
  tx: Tx;
  referrerId: string;
  pixKey: { id: string; masked: string };
  commissionId: string;
  adminUserId: string;
  now: Date;
}): Promise<void> {
  const sample = SAMPLE_PAYOUTS.paid;
  const existing = await tx.payout.findFirst({
    where: { referrerId, idempotencyKey: sample.idempotencyKey },
    select: { id: true },
  });
  if (existing) return;
  const commission = await tx.commission.findUniqueOrThrow({
    where: { id: commissionId },
    select: { amountCents: true },
  });
  const requestedAt = ago({ now, days: sample.requestedDaysAgo });
  const paidAt = ago({ now, days: sample.paidDaysAgo });
  const payoutId = uuidV7({ now: requestedAt.getTime() });
  await tx.payout.create({
    data: {
      id: payoutId,
      createdAt: requestedAt,
      referrerId,
      amountCents: commission.amountCents,
      status: 'paid',
      pixKeyId: pixKey.id,
      pixKeyMasked: pixKey.masked,
      externalRef: sample.externalRef,
      gatewayTransferId: 'seed-transfer-1',
      idempotencyKey: sample.idempotencyKey,
      requestedAt,
      processingAt: addDaysTo({ date: requestedAt, days: 1 }),
      paidAt,
      paidByUserId: adminUserId,
    },
  });
  await tx.commission.update({
    where: { id: commissionId },
    data: { payoutId, status: 'paid', paidAt },
  });
}

/**
 * O repasse pedido de Juliana (na fila do Admin): a comissão de Sofia e Matheus
 * mais um ajuste manual do Admin (Repasse RN04). Devolve o id do ajuste.
 */
async function upsertRequestedPayout({
  tx,
  referrerId,
  pixKey,
  commissionId,
  adminUserId,
  now,
}: {
  tx: Tx;
  referrerId: string;
  pixKey: { id: string; masked: string };
  commissionId: string;
  adminUserId: string;
  now: Date;
}): Promise<string> {
  const sample = SAMPLE_PAYOUTS.requested;
  const adjustmentWhere = { referrerId, reason: 'manual' as const, note: SAMPLE_ADJUSTMENT.note };
  const existing = await tx.payout.findFirst({
    where: { referrerId, idempotencyKey: sample.idempotencyKey },
    select: { id: true },
  });
  if (!existing) {
    const commission = await tx.commission.findUniqueOrThrow({
      where: { id: commissionId },
      select: { amountCents: true },
    });
    const amountCents = commission.amountCents + SAMPLE_ADJUSTMENT.amountCents;
    const { payoutMinCents } = await tx.referralSettings.findFirstOrThrow({
      select: { payoutMinCents: true },
    });
    if (amountCents < payoutMinCents)
      throw new Error('O repasse de exemplo ficou abaixo do mínimo das Configurações.');
    const requestedAt = ago({ now, days: sample.requestedDaysAgo });
    const payoutId = uuidV7({ now: requestedAt.getTime() });
    await tx.payout.create({
      data: {
        id: payoutId,
        createdAt: requestedAt,
        referrerId,
        amountCents,
        status: 'requested',
        pixKeyId: pixKey.id,
        pixKeyMasked: pixKey.masked,
        externalRef: sample.externalRef,
        idempotencyKey: sample.idempotencyKey,
        requestedAt,
      },
    });
    await tx.commission.update({ where: { id: commissionId }, data: { payoutId } });
    await tx.commissionAdjustment.create({
      data: {
        referrerId,
        amountCents: SAMPLE_ADJUSTMENT.amountCents,
        reason: 'manual',
        note: SAMPLE_ADJUSTMENT.note,
        createdByUserId: adminUserId,
        payoutId,
        createdAt: requestedAt,
      },
    });
  }
  const adjustment = await tx.commissionAdjustment.findFirstOrThrow({
    where: adjustmentWhere,
    select: { id: true },
  });
  return adjustment.id;
}

/** Um alerta aberto por tipo e entidade (B9-7): o que já existe, aberto ou resolvido, fica. */
async function upsertAlert({
  tx,
  type,
  entityType,
  entityId,
  data,
  now,
}: {
  tx: Tx;
  type: 'pix_key_churn' | 'manual_adjustment';
  entityType: string;
  entityId: string;
  data: Prisma.InputJsonValue;
  now: Date;
}): Promise<void> {
  const existing = await tx.alert.findFirst({
    where: { type, entityType, entityId },
    select: { id: true },
  });
  if (existing) return;
  await tx.alert.create({
    data: { id: uuidV7({ now: now.getTime() }), type, entityType, entityId, data, createdAt: now },
  });
}
