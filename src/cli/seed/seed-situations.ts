import type { Prisma } from '@/generated/prisma/client';
import { addMonths, monthsCovered, priceQuote } from '@/modules/billing/domain/payments/pricing';
import { newCommission } from '@/modules/billing/domain/payouts/commission';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import {
  SAMPLE_BLOCKED_WEDDING,
  SAMPLE_COURTESY,
  SAMPLE_HELD_PAYOUT,
  SAMPLE_REJECTED_PAYOUT,
  SAMPLE_SITUATION_PAYMENTS,
  SAMPLE_SUPPORT_ALERT,
  type SampleSituationPayment,
} from './sample-situations';
import { seedCommissionParts, seedInstallments } from './seed-commission-parts';
import type { SeedCrypto } from './seed-crypto';

type Tx = Prisma.TransactionClient;
type SeedReferrer = {
  id: string;
  ratePercent: number;
  status: 'active' | 'blocked' | 'inactive';
  taxIdHash: string | null;
};

const DAY_MS = 86_400_000;
const GATEWAY_FEE_PERCENT = 4;
/** O mínimo de repasse (chk_payouts_amount). */
const PAYOUT_MIN_CENTS = 5_000;
const ago = ({ now, days }: { now: Date; days: number }) => new Date(now.getTime() - days * DAY_MS);
const asDate = (day: string) => new Date(`${day}T00:00:00Z`);

/**
 * As situações de cobrança que faltavam ao seed (decisão 444; ver
 * `sample-situations.ts`). Roda depois do resto da cobrança, na mesma transação,
 * e é regravada a cada execução (o `clearCommerce` apaga os pagamentos pelas
 * chaves, a cortesia e o alerta; o bloqueio do casamento é reposto aqui).
 */
export async function upsertSituations({
  tx,
  weddings,
  referrers,
  pixKeys,
  adminUserId,
  crypto,
  settings,
  now,
}: {
  tx: Tx;
  weddings: Map<string, string>;
  referrers: { juliana: SeedReferrer; lucas: SeedReferrer };
  pixKeys: Map<string, { id: string; masked: string }>;
  adminUserId: string;
  crypto: SeedCrypto;
  settings: { referralDiscountPercent: number; commissionHoldDays: number };
  now: Date;
}): Promise<void> {
  const weddingOf = (slug: string) => {
    const id = weddings.get(slug);
    if (!id) throw new Error(`Casamento de exemplo desconhecido: ${slug}`);
    return id;
  };

  // Lucas é o indicador do casamento de Larissa e Pedro (o vendedor de exemplo ganha comissão).
  await tx.wedding.update({
    where: { id: weddingOf('larissa-e-pedro') },
    data: { referrerId: referrers.lucas.id, referralSource: 'referral_link' },
  });

  const commissionByPayment = new Map<string, string>();
  for (const sample of SAMPLE_SITUATION_PAYMENTS) {
    const commissionId = await createSituationPayment({
      tx,
      sample,
      weddingId: weddingOf(sample.weddingSlug),
      referrer: sample.referrer ? referrers[sample.referrer] : null,
      settings,
      crypto,
      now,
    });
    if (commissionId) commissionByPayment.set(sample.idempotencyKey, commissionId);
  }

  await blockWedding({ tx, weddingId: weddingOf(SAMPLE_BLOCKED_WEDDING.slug), adminUserId, now });
  await grantCourtesy({ tx, weddingId: weddingOf(SAMPLE_COURTESY.weddingSlug), adminUserId, now });

  const heldCommission = commissionByPayment.get(
    SAMPLE_SITUATION_PAYMENTS.find(({ status }) => status === 'disputed')?.idempotencyKey ?? '',
  );
  const lucasKey = pixKeys.get('lucas');
  const julianaKey = pixKeys.get('juliana');
  if (!heldCommission || !lucasKey || !julianaKey)
    throw new Error('Faltam a comissão contestada ou as chaves Pix de exemplo.');
  await createHeldPayout({
    tx,
    referrerId: referrers.lucas.id,
    pixKey: lucasKey,
    commissionId: heldCommission,
  });
  await createRejectedPayout({
    tx,
    referrerId: referrers.juliana.id,
    pixKey: julianaKey,
    now,
  });

  const disputed = SAMPLE_SITUATION_PAYMENTS.find(({ status }) => status === 'disputed');
  const disputedPayment = disputed
    ? await tx.payment.findFirstOrThrow({
        where: { idempotencyKey: disputed.idempotencyKey },
        select: { id: true, weddingId: true, shortCode: true, disputeDeadline: true },
      })
    : null;
  if (disputedPayment)
    await tx.alert.create({
      data: {
        id: uuidV7({ now: now.getTime() }),
        createdAt: now,
        type: 'payment_disputed',
        weddingId: disputedPayment.weddingId,
        entityType: 'payment',
        entityId: disputedPayment.id,
        data: {
          shortCode: disputedPayment.shortCode,
          disputeDeadline: disputedPayment.disputeDeadline?.toISOString().slice(0, 10) ?? null,
          paymentStatus: 'disputed',
        },
      },
    });
  // As falhas só se gravam uma vez (o log não se apaga); o alerta é regravado a cada execução.
  const logged = await tx.applicationLog.count({
    where: { action: 'login.code_failed', entityId: SAMPLE_SUPPORT_ALERT.entityId },
  });
  if (logged === 0)
    await tx.applicationLog.createMany({
      data: Array.from({ length: SAMPLE_SUPPORT_ALERT.failures }, (_, index) => ({
        id: uuidV7({ now: now.getTime() - (index + 1) * 60_000 }),
        createdAt: new Date(now.getTime() - (index + 1) * 60_000),
        actorKind: 'system' as const,
        action: 'login.code_failed',
        entityType: SAMPLE_SUPPORT_ALERT.entityType,
        entityId: SAMPLE_SUPPORT_ALERT.entityId,
      })),
    });
  await tx.alert.create({
    data: {
      id: uuidV7({ now: now.getTime() }),
      createdAt: now,
      type: 'login_abuse',
      entityType: SAMPLE_SUPPORT_ALERT.entityType,
      entityId: SAMPLE_SUPPORT_ALERT.entityId,
      data: SAMPLE_SUPPORT_ALERT.data,
    },
  });
}

/** Um pagamento da situação, com a comissão que nasce dele (a de Larissa e a de Beatriz e Gabriela, em Juliana e Lucas). */
async function createSituationPayment({
  tx,
  sample,
  weddingId,
  referrer,
  settings,
  crypto,
  now,
}: {
  tx: Tx;
  sample: SampleSituationPayment;
  weddingId: string;
  referrer: SeedReferrer | null;
  settings: { referralDiscountPercent: number; commissionHoldDays: number };
  crypto: SeedCrypto;
  now: Date;
}): Promise<string | null> {
  const paidAt = ago({ now, days: sample.paidDaysAgo });
  const wedding = await tx.wedding.findUniqueOrThrow({
    where: { id: weddingId },
    select: { endDate: true, paidThrough: true, eventDate: true },
  });
  let periodStart: string;
  let periodEnd: string;
  let months: number;
  if (sample.kind === 'extension') {
    if (!wedding.endDate || !sample.extensionMonths)
      throw new Error(
        `A extensão de exemplo precisa de data de saída do ar (${sample.weddingSlug}).`,
      );
    periodStart = wedding.endDate.toISOString().slice(0, 10);
    months = sample.extensionMonths;
    periodEnd = addMonths({ day: periodStart, months });
  } else {
    periodStart = localDate({ at: paidAt, timezone: 'America/Sao_Paulo' });
    // O rascunho que já pagou e foi reembolsado não tem data de saída do ar: vale a de
    // 3 meses depois do casamento, como a do publicado (nunca antes do início).
    const afterEvent = addMonths({
      day: wedding.eventDate?.toISOString().slice(0, 10) ?? periodStart,
      months: 3,
    });
    periodEnd = wedding.endDate?.toISOString().slice(0, 10) ?? afterEvent;
    if (periodEnd <= periodStart) periodEnd = addMonths({ day: periodStart, months: 3 });
    months = monthsCovered({ start: periodStart, endDate: periodEnd });
  }
  const lines = priceQuote({
    kind: sample.kind,
    monthsCovered: months,
    method: sample.method,
    installments: sample.installments,
    referralDiscountPercent: referrer ? settings.referralDiscountPercent : null,
  });
  const payer = crypto.taxIdHasher.digest({ taxId: sample.payerTaxId });
  const fee = Math.round((lines.totalCents * GATEWAY_FEE_PERCENT) / 100);
  const paymentId = uuidV7({ now: paidAt.getTime() });
  const seq = SAMPLE_SITUATION_PAYMENTS.indexOf(sample) + 101;
  const refund = sample.refund;
  await tx.payment.create({
    data: {
      id: paymentId,
      createdAt: paidAt,
      weddingId,
      kind: sample.kind,
      status: sample.status,
      method: sample.method,
      installments: lines.installments,
      priceVersion: lines.priceVersion,
      periodStart: asDate(periodStart),
      periodEnd: asDate(periodEnd),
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
      ...(sample.kind === 'extension'
        ? {
            previousEndDate: wedding.endDate,
            previousPaidThrough: wedding.paidThrough,
          }
        : {}),
      ...(refund
        ? {
            refundOrigin: 'couple' as const,
            refundRequestedAt: ago({ now, days: refund.requestedDaysAgo }),
            refundReason: refund.reason,
            refundedAt:
              refund.completedDaysAgo === null ? null : ago({ now, days: refund.completedDaysAgo }),
          }
        : {}),
      ...(sample.disputeOpenedDaysAgo !== undefined
        ? {
            disputedAt: ago({ now, days: sample.disputeOpenedDaysAgo }),
            // O prazo da defesa: 14 dias depois de aberta (Pagamentos RN06).
            disputeDeadline: ago({ now, days: sample.disputeOpenedDaysAgo - 14 }),
          }
        : {}),
    },
  });
  if (sample.kind === 'extension')
    await tx.wedding.update({
      where: { id: weddingId },
      data: { endDate: asDate(periodEnd), paidThrough: asDate(periodEnd) },
    });

  const installments = await seedInstallments({
    tx,
    paymentId,
    method: sample.method,
    installments: lines.installments,
    paidAt,
    now,
  });
  if (!referrer || !sample.commission) return null;
  const commission = newCommission({
    amountCents: lines.totalCents,
    installmentInterestCents: lines.installmentInterestCents,
    ratePercent: referrer.ratePercent,
    referrerStatus: referrer.status,
    referrerTaxIdHash: referrer.taxIdHash,
    payerTaxIdHash: payer.hash,
  });
  if (commission.kind === 'none') return null;
  const parts = await seedCommissionParts({
    tx,
    payment: { id: paymentId, weddingId, referrerId: referrer.id, paidAt },
    installments,
    commission: { ...commission, ratePercent: referrer.ratePercent },
    fixed: {
      status: sample.commission,
      reversedAt:
        sample.commission === 'reversed'
          ? ago({ now, days: sample.refund?.completedDaysAgo ?? 0 })
          : null,
    },
    holdDays: settings.commissionHoldDays,
    now,
  });
  return parts[0].id;
}

/** O casamento bloqueado pelo Admin; a comissão dele fica blocked/wedding_blocked (feita no pagamento de exemplo). */
async function blockWedding({
  tx,
  weddingId,
  adminUserId,
  now,
}: {
  tx: Tx;
  weddingId: string;
  adminUserId: string;
  now: Date;
}): Promise<void> {
  await tx.wedding.update({
    where: { id: weddingId },
    data: {
      blockedAt: ago({ now, days: SAMPLE_BLOCKED_WEDDING.blockedDaysAgo }),
      blockedByUserId: adminUserId,
    },
  });
  // O motivo fica no log wedding.blocked, que o Backoffice lê (decisão 82); uma vez só, o log não se apaga.
  const logged = await tx.applicationLog.count({
    where: { weddingId, action: 'wedding.blocked', entityId: weddingId },
  });
  if (logged === 0)
    await tx.applicationLog.create({
      data: {
        createdAt: ago({ now, days: SAMPLE_BLOCKED_WEDDING.blockedDaysAgo }),
        action: 'wedding.blocked',
        actorKind: 'admin',
        actorUserId: adminUserId,
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data: { reason: SAMPLE_BLOCKED_WEDDING.reason, previousStatus: 'post_event' },
      },
    });
}

/** Cortesia do Admin: mais meses no casamento, como o Backoffice grava (Backoffice - cobrança); uma por data de base. */
async function grantCourtesy({
  tx,
  weddingId,
  adminUserId,
  now,
}: {
  tx: Tx;
  weddingId: string;
  adminUserId: string;
  now: Date;
}): Promise<void> {
  const wedding = await tx.wedding.findUniqueOrThrow({
    where: { id: weddingId },
    select: { endDate: true, paidThrough: true },
  });
  if (!wedding.endDate)
    throw new Error('O casamento da cortesia de exemplo não tem data de saída do ar.');
  const previousEndDate = wedding.endDate.toISOString().slice(0, 10);
  // courtesy_extensions só recebe INSERT (nem o Backoffice apaga): a cortesia já gravada para esta
  // data de base é reaproveitada; se a data de base mudou com o dia (o ciclo de vida é relativo,
  // decisão 442), entra uma cortesia nova, como o Admin faria, e a data volta a valer a dela.
  const existing = await tx.courtesyExtension.findFirst({
    where: { weddingId, reason: SAMPLE_COURTESY.reason, previousEndDate: wedding.endDate },
    select: { newEndDate: true },
  });
  if (existing) {
    await tx.wedding.update({
      where: { id: weddingId },
      data: { endDate: existing.newEndDate, paidThrough: existing.newEndDate },
    });
    return;
  }
  const newEndDate = addMonths({ day: previousEndDate, months: SAMPLE_COURTESY.months });
  const createdAt = ago({ now, days: SAMPLE_COURTESY.daysAgo });
  await tx.courtesyExtension.create({
    data: {
      id: uuidV7({ now: createdAt.getTime() }),
      createdAt,
      weddingId,
      adminUserId,
      months: SAMPLE_COURTESY.months,
      reason: SAMPLE_COURTESY.reason,
      previousEndDate: wedding.endDate,
      previousPaidThrough: wedding.paidThrough,
      newEndDate: asDate(newEndDate),
      periodStart: wedding.endDate,
      periodEnd: asDate(newEndDate),
    },
  });
  await tx.wedding.update({
    where: { id: weddingId },
    data: { endDate: asDate(newEndDate), paidThrough: asDate(newEndDate) },
  });
}

/** O repasse de Lucas retido pela contestação: a primeira parte da comissão de Larissa e Pedro, held, vai nele (Repasse RN06). */
async function createHeldPayout({
  tx,
  referrerId,
  pixKey,
  commissionId,
}: {
  tx: Tx;
  referrerId: string;
  pixKey: { id: string; masked: string };
  commissionId: string;
}): Promise<void> {
  const commission = await tx.commission.findUniqueOrThrow({
    where: { id: commissionId },
    select: { amountCents: true },
  });
  // Abaixo do mínimo de repasse (R$ 50,00), um ajuste manual do Admin completa, como no repasse
  // pedido de Juliana: depende do prazo do casamento no dia em que o seed roda.
  const topUpCents = Math.max(0, PAYOUT_MIN_CENTS - commission.amountCents);
  // Comissão held não entra em repasse: o pedido é do dia seguinte à liberação e anterior à contestação.
  const disputedAt = await tx.commission.findUniqueOrThrow({
    where: { id: commissionId },
    select: { availableAt: true, payment: { select: { disputedAt: true } } },
  });
  const requestedAt = new Date(disputedAt.availableAt.getTime() + DAY_MS);
  if (!disputedAt.payment.disputedAt || requestedAt >= disputedAt.payment.disputedAt)
    throw new Error(
      'O prazo de liberação deixa o repasse retido de exemplo depois da contestação.',
    );
  const payoutId = uuidV7({ now: requestedAt.getTime() });
  await tx.payout.create({
    data: {
      id: payoutId,
      createdAt: requestedAt,
      referrerId,
      amountCents: commission.amountCents + topUpCents,
      status: 'held',
      holdReason: 'dispute',
      pixKeyId: pixKey.id,
      pixKeyMasked: pixKey.masked,
      externalRef: SAMPLE_HELD_PAYOUT.externalRef,
      idempotencyKey: SAMPLE_HELD_PAYOUT.idempotencyKey,
      requestedAt,
    },
  });
  await tx.commission.update({ where: { id: commissionId }, data: { payoutId } });
  if (topUpCents > 0)
    await tx.commissionAdjustment.create({
      data: {
        referrerId,
        amountCents: topUpCents,
        reason: 'manual',
        note: 'Ajuste de exemplo: completa o mínimo do repasse.',
        payoutId,
        createdAt: requestedAt,
      },
    });
}

/** O repasse que o Admin recusou, com o motivo (as comissões voltam à lista: não há mais nenhuma nele). */
async function createRejectedPayout({
  tx,
  referrerId,
  pixKey,
  now,
}: {
  tx: Tx;
  referrerId: string;
  pixKey: { id: string; masked: string };
  now: Date;
}): Promise<void> {
  // O repasse recusado levaria o saldo de então: a primeira parte da de Sofia e Matheus e a de Paula e Diego
  // (a dele só foi bloqueada depois). Pede-se depois de as duas liberarem.
  const balance = await tx.commission.findMany({
    where: {
      wedding: { slug: { in: ['sofia-e-matheus', 'paula-e-diego'] } },
      installmentNumber: 1,
    },
    select: { amountCents: true, availableAt: true },
  });
  const requestedAt = new Date(
    Math.max(
      now.getTime() - SAMPLE_REJECTED_PAYOUT.requestedDaysAgo * DAY_MS,
      ...balance.map(({ availableAt }) => availableAt.getTime() + DAY_MS),
    ),
  );
  await tx.payout.create({
    data: {
      id: uuidV7({ now: requestedAt.getTime() }),
      createdAt: requestedAt,
      referrerId,
      amountCents: Math.max(
        PAYOUT_MIN_CENTS,
        balance.reduce((sum, { amountCents }) => sum + amountCents, 0),
      ),
      status: 'rejected',
      pixKeyId: pixKey.id,
      pixKeyMasked: pixKey.masked,
      externalRef: SAMPLE_REJECTED_PAYOUT.externalRef,
      idempotencyKey: SAMPLE_REJECTED_PAYOUT.idempotencyKey,
      requestedAt,
      rejectedAt: new Date(requestedAt.getTime() + DAY_MS),
      rejectReason: SAMPLE_REJECTED_PAYOUT.reason,
    },
  });
}
