/** Uma parcela do pagamento: quando deve entrar na conta do Kore e quando entrou. */
export interface PaymentInstallment {
  number: number;
  expectedAt: Date;
  receivedAt: Date | null;
}

/** O cartão parcelado entra uma parcela a cada 32 dias, a primeira 32 dias depois de pago. */
export const CARD_INSTALLMENT_DAYS = 32;

/** A parcela que passa tanto da previsão sem entrar abre alerta (decisão 524(6)). */
export const LATE_INSTALLMENT_AFTER_MS = 5 * 24 * 60 * 60_000;

/**
 * As parcelas a gravar, do que o gateway disse (decisão 521(2)). O Pix confirmado já é
 * dinheiro na conta: a parcela única entrou com o pagamento. No cartão, vale o que o gateway
 * informa de cada parcela; a data futura é previsão, nunca recebimento.
 */
export function installmentsToRecord({
  payment,
  charge,
  now,
}: {
  payment: { method: 'pix' | 'card'; installments: number; paidAt: Date | null };
  charge: { status: string; installments: readonly PaymentInstallment[] };
  now: Date;
}): PaymentInstallment[] {
  if (payment.method === 'pix') {
    if (charge.status !== 'confirmed') return [];
    const at = payment.paidAt ?? now;
    return [{ number: 1, expectedAt: at, receivedAt: at }];
  }
  return charge.installments
    .filter(({ number }) => number >= 1 && number <= payment.installments)
    .map((installment) => ({
      ...installment,
      receivedAt:
        installment.receivedAt && installment.receivedAt <= now ? installment.receivedAt : null,
    }));
}

/** O alerta `installment_late` é um por parcela (decisão 527): "<pagamento>:<número>". */
export const LATE_INSTALLMENT_ENTITY = 'payment_installment';
export const lateInstallmentEntityId = ({
  paymentId,
  number,
}: {
  paymentId: string;
  number: number;
}): string => `${paymentId}:${number}`;

/** As parcelas atrasadas além da folga, pela ordem (decisão 524(6)). */
export function lateInstallments({
  installments,
  now,
}: {
  installments: readonly PaymentInstallment[];
  now: Date;
}): PaymentInstallment[] {
  return installments
    .filter(
      ({ expectedAt, receivedAt }) =>
        receivedAt === null && expectedAt.getTime() + LATE_INSTALLMENT_AFTER_MS < now.getTime(),
    )
    .sort((left, right) => left.number - right.number);
}
