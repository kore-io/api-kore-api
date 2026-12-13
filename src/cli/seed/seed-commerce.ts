import type { Prisma } from '@/generated/prisma/client';
import { monthsCovered, priceQuote } from '@/modules/billing/domain/payments/pricing';
import { newCommission } from '@/modules/billing/domain/payouts/commission';
import { maskPixKey, normalizePixKey } from '@/shared/kernel/pix/pix-key';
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
import { SAMPLE_SITUATION_PAYMENTS, SAMPLE_SUPPORT_ALERT } from './sample-situations';
import { seedCommissionParts, seedInstallments } from './seed-commission-parts';
import type { SeedCrypto } from './seed-crypto';
import { upsertSituations } from './seed-situations';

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

  await clearCommerce({ tx, referrerIds: { juliana: juliana.id, lucas: lucas.id } });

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
  const commissionIds = new Map<string, string[]>();
  for (const sample of SAMPLE_PAYMENTS) {
    const weddingId = weddings.get(sample.weddingSlug);
    if (!weddingId) throw new Error(`Casamento de exemplo desconhecido: ${sample.weddingSlug}`);
    const parts = await upsertPayment({
      tx,
      sample,
      weddingId,
      referrer: { id: juliana.id, ratePercent: juliana.ratePercent, status: juliana.status },
      referrerTaxIdHash: julianaTaxIdHash,
      settings,
      crypto,
      now,
    });
    if (parts.length > 0) commissionIds.set(sample.idempotencyKey, parts);
  }

  /** As partes da comissão do pagamento de exemplo, da primeira à última. */
  const commissionOf = (commission: SamplePayment['commission']): string[] => {
    const sample = SAMPLE_PAYMENTS.find((payment) => payment.commission === commission);
    const ids = sample && commissionIds.get(sample.idempotencyKey);
    if (!ids) throw new Error(`Comissão de exemplo sem pagamento: ${commission}`);
    return ids;
  };
  const julianaKey = activePixKeys.get('juliana');
  if (!julianaKey) throw new Error('A chave Pix de exemplo de Juliana não foi gravada.');

  await upsertPaidPayout({
    tx,
    referrerId: juliana.id,
    pixKey: julianaKey,
    commissionIds: commissionOf('in_paid_payout'),
    adminUserId,
    now,
  });
  const adjustmentId = await upsertRequestedPayout({
    tx,
    referrerId: juliana.id,
    pixKey: julianaKey,
    commissionId: commissionOf('in_open_payout')[0],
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
  await upsertSituations({
    tx,
    weddings,
    referrers: { juliana, lucas },
    pixKeys: activePixKeys,
    adminUserId,
    crypto,
    settings,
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
 * Apaga a cobrança e o repasse de Juliana e de Lucas, para gravar de novo com as
 * datas relativas ao dia (decisão 442). Como alguém pode ter usado o exemplo (trocado
 * a chave, pedido outro repasse, lançado um ajuste de estorno), apaga tudo deles, e não
 * só o que o seed gravou: ajustes (os das comissões de exemplo antes delas), repasses,
 * chaves Pix e os alertas desses registros. Só atinge os dois indicadores de exemplo e
 * os pagamentos da Idempotency-Key do seed.
 */
async function clearCommerce({
  tx,
  referrerIds,
}: {
  tx: Tx;
  referrerIds: Record<'juliana' | 'lucas', string>;
}): Promise<void> {
  const owners = [referrerIds.juliana, referrerIds.lucas];
  const payments = await tx.payment.findMany({
    where: {
      idempotencyKey: {
        in: [...SAMPLE_PAYMENTS, ...SAMPLE_SITUATION_PAYMENTS].map(
          ({ idempotencyKey }) => idempotencyKey,
        ),
      },
    },
    select: { id: true, commissions: { select: { id: true } } },
  });
  const commissionIds = payments.flatMap(({ commissions }) => commissions.map(({ id }) => id));
  const adjustments = await tx.commissionAdjustment.findMany({
    where: { OR: [{ referrerId: { in: owners } }, { commissionId: { in: commissionIds } }] },
    select: { id: true },
  });
  const payouts = await tx.payout.findMany({
    where: { referrerId: { in: owners } },
    select: { id: true },
  });
  const entityIds = [
    ...payments.map(({ id }) => id),
    SAMPLE_SUPPORT_ALERT.entityId,
    ...owners,
    ...commissionIds,
    ...adjustments.map(({ id }) => id),
    ...payouts.map(({ id }) => id),
  ];
  await tx.alert.deleteMany({
    where: {
      OR: [
        { entityId: { in: entityIds } },
        // O da parcela atrasada é "<pagamento>:<número>" (decisão 527).
        ...payments.map(({ id }) => ({ entityId: { startsWith: `${id}:` } })),
      ],
    },
  });
  await tx.commissionAdjustment.deleteMany({
    where: { id: { in: adjustments.map(({ id }) => id) } },
  });
  await tx.commission.deleteMany({ where: { id: { in: commissionIds } } });
  await tx.payout.deleteMany({ where: { id: { in: payouts.map(({ id }) => id) } } });
  await tx.payment.deleteMany({ where: { id: { in: payments.map(({ id }) => id) } } });
  await tx.referrerPixKey.deleteMany({ where: { referrerId: { in: owners } } });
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
}): Promise<string[]> {
  const existing = await tx.payment.findFirst({
    where: { weddingId, idempotencyKey: sample.idempotencyKey },
    select: {
      id: true,
      commissions: { select: { id: true }, orderBy: { installmentNumber: 'asc' } },
    },
  });
  if (existing) return existing.commissions.map(({ id }) => id);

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

  const installments = await seedInstallments({
    tx,
    paymentId,
    method: sample.method,
    installments: lines.installments,
    paidAt,
    now,
  });
  const commission = newCommission({
    amountCents: lines.totalCents,
    installmentInterestCents: lines.installmentInterestCents,
    ratePercent: referrer.ratePercent,
    referrerStatus: referrer.status,
    referrerTaxIdHash,
    payerTaxIdHash: payer.hash,
  });
  if (commission.kind === 'none') return [];
  const blockedByWedding = sample.commission === 'wedding_blocked';
  const parts = await seedCommissionParts({
    tx,
    payment: { id: paymentId, weddingId, referrerId: referrer.id, paidAt },
    installments,
    commission: { ...commission, ratePercent: referrer.ratePercent },
    fixed:
      blockedByWedding || commission.status === 'blocked'
        ? {
            status: 'blocked',
            blockReason: blockedByWedding ? 'wedding_blocked' : commission.blockReason,
          }
        : null,
    holdDays: settings.commissionHoldDays,
    now,
  });
  // No repasse pago vão todas as partes; no pedido, só a que já liberou (decisão 524(1)).
  const expected = {
    in_paid_payout: parts.every(({ status }) => status === 'available'),
    in_open_payout: parts[0].status === 'available',
    available: parts[0].status === 'available',
    pending: parts.every(({ status }) => status === 'pending'),
    self_referral: true,
    wedding_blocked: true,
  }[sample.commission];
  if (!expected)
    throw new Error(
      `A comissão de exemplo "${sample.commission}" não bate com as parcelas e o prazo de liberação de ${settings.commissionHoldDays} dias.`,
    );
  return parts.map(({ id }) => id);
}

/** O repasse já pago de Juliana: as duas partes da comissão de Ana e Marcos, pelo Pix de saída e com o Admin que o pagou. */
async function upsertPaidPayout({
  tx,
  referrerId,
  pixKey,
  commissionIds,
  adminUserId,
  now,
}: {
  tx: Tx;
  referrerId: string;
  pixKey: { id: string; masked: string };
  commissionIds: string[];
  adminUserId: string;
  now: Date;
}): Promise<void> {
  const sample = SAMPLE_PAYOUTS.paid;
  const existing = await tx.payout.findFirst({
    where: { referrerId, idempotencyKey: sample.idempotencyKey },
    select: { id: true },
  });
  if (existing) return;
  const { _sum } = await tx.commission.aggregate({
    where: { id: { in: commissionIds } },
    _sum: { amountCents: true },
  });
  const requestedAt = ago({ now, days: sample.requestedDaysAgo });
  const paidAt = ago({ now, days: sample.paidDaysAgo });
  const payoutId = uuidV7({ now: requestedAt.getTime() });
  await tx.payout.create({
    data: {
      id: payoutId,
      createdAt: requestedAt,
      referrerId,
      amountCents: _sum.amountCents ?? 0,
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
  await tx.commission.updateMany({
    where: { id: { in: commissionIds } },
    data: { payoutId, status: 'paid', paidAt },
  });
}

/**
 * O repasse pedido de Juliana (na fila do Admin): a primeira parte da comissão de Sofia e Matheus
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
