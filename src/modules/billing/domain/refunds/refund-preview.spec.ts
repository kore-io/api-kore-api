import {
  refundSituation,
  type RefundCommissionState,
  type RefundPaymentState,
  type WeddingRefundState,
} from './refund-preview';

const payment = (over: Partial<RefundPaymentState> & { id: string }): RefundPaymentState => ({
  code: `P-${over.id}`,
  kind: 'extension',
  status: 'paid',
  method: 'card',
  monthsCovered: 3,
  amountCents: 8700,
  appliedAt: new Date('2026-10-01T12:00:00Z'),
  paidAt: new Date('2026-10-01T12:00:00Z'),
  periodStart: '2027-02-14',
  periodEnd: '2027-05-14',
  previousEndDate: '2027-02-14',
  refundRequestedAt: null,
  disputeDeadline: null,
  ...over,
});

const publication = payment({
  id: 'pub',
  kind: 'publication',
  amountCents: 33710,
  monthsCovered: 12,
  periodStart: '2026-02-14',
  periodEnd: '2027-02-14',
  previousEndDate: null,
});

const commission = (over: Partial<RefundCommissionState>): RefundCommissionState => ({
  paymentId: 'pub',
  referrerId: 'r1',
  referrerName: 'Juliana Prado',
  amountCents: 6742,
  status: 'pending',
  payoutStatus: null,
  adjusted: false,
  ...over,
});

const wedding = (over: Partial<WeddingRefundState> = {}): WeddingRefundState => ({
  timezone: 'America/Sao_Paulo',
  endDate: '2027-05-14',
  payments: [publication],
  courtesyPeriodStarts: [],
  commissions: [],
  mismatches: [],
  ...over,
});

const nothing = { refundPreview: null, refundBlock: null, mismatch: null };

describe('refundSituation (Backoffice - cobrança RN05 e RN11; decisão 420)', () => {
  it('RN05 (decisão 422(5)) - a comissão paga e a de um repasse em processamento contam como já pagas; as outras, não', () => {
    const extensions = ['a', 'b', 'c', 'd'].map((id, index) =>
      payment({ id, periodStart: `2027-0${index + 2}-14` }),
    );
    const { refundPreview } = refundSituation({
      paymentId: 'pub',
      wedding: wedding({
        payments: [publication, ...extensions],
        commissions: [
          commission({ status: 'paid' }),
          commission({
            paymentId: 'a',
            amountCents: 100,
            status: 'held',
            payoutStatus: 'processing',
          }),
          commission({
            paymentId: 'b',
            amountCents: 200,
            status: 'available',
            payoutStatus: 'requested',
          }),
          commission({ paymentId: 'c', amountCents: 400, status: 'blocked' }),
          // A já estornada e a paga que já tem o ajuste não mudam com o reembolso.
          commission({ paymentId: 'd', referrerId: 'r2', amountCents: 800, status: 'reversed' }),
        ],
      }),
    });
    expect(refundPreview?.commissions).toEqual([
      { referrerName: 'Juliana Prado', totalCents: 7442, paidCents: 6842 },
    ]);
    expect(
      refundSituation({
        paymentId: 'pub',
        wedding: wedding({ commissions: [commission({ status: 'paid', adjusted: true })] }),
      }).refundPreview?.commissions,
    ).toEqual([]);
  });

  it('RN03 (decisão 420(2)) - cortesia depois e extensão mais recente juntas: vale a cortesia', () => {
    const first = payment({ id: 'a' });
    const second = payment({ id: 'b', periodStart: '2027-05-14', periodEnd: '2027-08-14' });
    const state = wedding({ payments: [publication, first, second] });
    expect(refundSituation({ paymentId: 'a', wedding: state }).refundBlock).toEqual({
      reason: 'not_last_extension',
      date: null,
    });
    expect(
      refundSituation({
        paymentId: 'a',
        wedding: { ...state, courtesyPeriodStarts: ['2027-08-14'] },
      }).refundBlock,
    ).toEqual({ reason: 'later_courtesy', date: null });
  });

  it('RN03 - a cortesia anterior à extensão não bloqueia, e a publicação nunca é bloqueada por ela', () => {
    const extension = payment({ id: 'a', periodStart: '2027-03-14', periodEnd: '2027-06-14' });
    const state = wedding({
      payments: [publication, extension],
      courtesyPeriodStarts: ['2027-02-14'],
    });
    expect(refundSituation({ paymentId: 'a', wedding: state }).refundBlock).toBeNull();
    expect(refundSituation({ paymentId: 'pub', wedding: state }).refundBlock).toBeNull();
  });

  it('RN05 - o dia do pedido é o do fuso do casamento; sem prazo da defesa, a data fica nula', () => {
    const at = (over: Partial<RefundPaymentState>) =>
      refundSituation({
        paymentId: 'pub',
        wedding: wedding({ timezone: null, payments: [{ ...publication, ...over }] }),
      });
    expect(
      at({ status: 'refund_requested', refundRequestedAt: new Date('2026-09-21T02:00:00Z') }),
    ).toEqual({ ...nothing, refundBlock: { reason: 'already_requested', date: '2026-09-20' } });
    expect(at({ status: 'disputed' })).toEqual({
      ...nothing,
      refundBlock: { reason: 'disputed', date: null },
    });
  });

  it('RN05 e RN11 - sem o que reembolsar, nada: reembolsado, pendente, e pago não aplicado sem o alerta', () => {
    for (const over of [
      { status: 'refunded' },
      { status: 'pending', paidAt: null, appliedAt: null },
      { appliedAt: null },
    ])
      expect(
        refundSituation({
          paymentId: 'pub',
          wedding: wedding({ payments: [{ ...publication, ...over }] }),
        }),
      ).toEqual(nothing);
  });
});
