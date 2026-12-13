import { ASAAS_WEBHOOK_TOKEN_HEADER, verifyAsaasWebhook } from './asaas-webhook';

const secret = 'segredo-de-teste-do-webhook-do-asaas-0001';

/** O formato do exemplo da documentação, com dados fictícios. */
const body = {
  id: 'evt_05b708f961d739ea7eba7e4db318f621&368604920',
  event: 'PAYMENT_RECEIVED',
  dateCreated: '2026-12-13 16:45:03',
  account: { id: '47ed0d25-f9fb-4b35-b23a-d8895caf92b7', ownerId: null },
  payment: {
    object: 'payment',
    id: 'pay_080225913252',
    customer: 'cus_G7Dvo4iphUNk',
    value: 337.1,
    netValue: 335.11,
    externalReference: 'pay-1',
    billingType: 'PIX',
    status: 'RECEIVED',
    creditCard: { creditCardNumber: '8829', creditCardToken: 'token-do-cartao' },
  },
};

const verify = (raw: unknown, token: string | string[] | undefined = secret) =>
  verifyAsaasWebhook({
    headers: { [ASAAS_WEBHOOK_TOKEN_HEADER]: token },
    rawBody: Buffer.from(typeof raw === 'string' ? raw : JSON.stringify(raw)),
    webhookSecret: secret,
  });

describe('verifyAsaasWebhook (Publicar e pagar RN09)', () => {
  it('RN09 - segredo errado, repetido ou ausente: recusado, até no evento que seria ignorado', () => {
    const unknown = { ...body, event: 'PAYMENT_CREATED' };
    for (const raw of [body, unknown, '{']) {
      expect(verify(raw, 'outro')).toEqual({ kind: 'invalid_signature' });
      expect(verify(raw, [secret, secret])).toEqual({ kind: 'invalid_signature' });
      expect(
        verifyAsaasWebhook({
          headers: {},
          rawBody: Buffer.from(JSON.stringify(raw)),
          webhookSecret: secret,
        }),
      ).toEqual({ kind: 'invalid_signature' });
    }
  });

  it('B2-15 - devolve o evento normalizado em centavos, só com os campos permitidos', () => {
    expect(verify(body)).toEqual({
      kind: 'event',
      event: {
        gatewayEventId: body.id,
        type: 'charge.received',
        externalReference: 'pay-1',
        gatewayPaymentId: 'pay_080225913252',
        chargedCents: 33710,
        feeCents: 199,
        netCents: 33511,
      },
    });
  });

  it('RN12 - centavos inteiros, mesmo quando o decimal não é exato', () => {
    const payment = { ...body.payment, value: 19.99, netValue: 18 };
    expect(verify({ ...body, payment })).toMatchObject({
      event: { chargedCents: 1999, feeCents: 199, netCents: 1800 },
    });
  });

  it('RN09 - evento que não é de pagamento não leva valor', () => {
    expect(verify({ ...body, event: 'PAYMENT_OVERDUE' })).toMatchObject({
      event: { chargedCents: null, feeCents: null, netCents: null },
    });
  });

  it('B2-7 - a parcela nunca entra como total: os valores vão nulos', () => {
    const payment = { ...body.payment, installment: '2765d086-c7c5-5cca-898a-4262d212587c' };
    expect(verify({ ...body, payment })).toMatchObject({
      kind: 'event',
      event: { chargedCents: null, feeCents: null, netCents: null },
    });
  });

  it.each([
    ['PAYMENT_CONFIRMED', 'charge.confirmed'],
    ['PAYMENT_RECEIVED', 'charge.received'],
    ['PAYMENT_CREDIT_CARD_CAPTURE_REFUSED', 'charge.refused'],
    ['PAYMENT_REPROVED_BY_RISK_ANALYSIS', 'charge.refused'],
    ['PAYMENT_OVERDUE', 'charge.overdue'],
    ['PAYMENT_DELETED', 'charge.canceled'],
    ['PAYMENT_REFUNDED', 'charge.refunded'],
    ['PAYMENT_REFUND_DENIED', 'charge.refund_failed'],
    ['PAYMENT_CHARGEBACK_REQUESTED', 'charge.disputed'],
    ['PAYMENT_CHARGEBACK_DISPUTE', 'charge.disputed'],
    ['PAYMENT_AWAITING_CHARGEBACK_REVERSAL', 'charge.dispute_won'],
  ])('RN09 - %s vira %s', (event, type) => {
    expect(verify({ ...body, event })).toMatchObject({ kind: 'event', event: { type } });
  });

  it.each(['PAYMENT_CREATED', 'PAYMENT_PARTIALLY_REFUNDED', 'TRANSFER_DONE', 'EVENTO_NOVO'])(
    'RN09 - %s autenticado é ignorado, nunca tratado como pago, mesmo sem id nem cobrança',
    (event) => {
      expect(verify({ event })).toEqual({ kind: 'ignored', eventType: event });
    },
  );

  it('RN09 - corpo ilegível ou sem o nome do evento: malformado', () => {
    for (const raw of ['{', 'null', '[]', {}, { ...body, event: 1 }])
      expect(verify(raw)).toEqual({ kind: 'malformed' });
  });

  it('Decisão 514 - evento usado sem id ou sem cobrança: incompleto, só com o nome do evento', () => {
    for (const raw of [
      { ...body, id: undefined },
      { ...body, payment: undefined },
      { ...body, payment: { ...body.payment, id: null } },
    ]) {
      expect(verify(raw)).toEqual({ kind: 'incomplete', eventType: 'PAYMENT_RECEIVED' });
    }
  });
});
