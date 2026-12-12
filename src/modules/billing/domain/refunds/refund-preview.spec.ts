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
  referrerNameAccountDeleted: false,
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
      {
        referrerName: 'Juliana Prado',
        referrerNameAccountDeleted: false,
        totalCents: 7442,
        paidCents: 6842,
      },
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

  it('RN05 (decisão 427) - item e total pelo recebido: o do alerta aberto ou resolvido; sem alerta, o valor do pagamento', () => {
    const extension = payment({ id: 'a' });
    const state = wedding({
      payments: [publication, extension],
      mismatches: [
        { paymentId: 'pub', receivedCents: 34000, open: false },
        { paymentId: 'pub', receivedCents: 34210, open: false },
      ],
    });
    const preview = refundSituation({ paymentId: 'pub', wedding: state });
    expect(preview.mismatch).toBeNull();
    expect(preview.refundPreview?.items.map((line) => line.amountCents)).toEqual([34210, 8700]);
    expect(preview.refundPreview?.totalCents).toBe(42910);
    expect(
      refundSituation({
        paymentId: 'pub',
        wedding: {
          ...state,
          mismatches: [{ paymentId: 'pub', receivedCents: 30000, open: true }, ...state.mismatches],
        },
      }).refundPreview?.items[0].amountCents,
    ).toBe(30000);
  });

  it('RN11 - o não aplicado só com o alerta aberto: com ele resolvido, nada', () => {
    const unapplied = { ...publication, appliedAt: null };
    expect(
      refundSituation({
        paymentId: 'pub',
        wedding: wedding({
          payments: [unapplied],
          mismatches: [{ paymentId: 'pub', receivedCents: 30000, open: false }],
        }),
      }),
    ).toEqual(nothing);
  });

  it('RN03 - a extensão posterior só conta se aplicada, paga ou contestada, e de período depois', () => {
    const target = payment({ id: 'a' });
    const blockWith = (over: Partial<RefundPaymentState>) =>
      refundSituation({
        paymentId: 'a',
        wedding: wedding({
          payments: [publication, target, payment({ id: 'b', periodStart: '2027-05-14', ...over })],
        }),
      }).refundBlock?.reason ?? null;
    expect(blockWith({})).toBe('not_last_extension');
    expect(blockWith({ status: 'disputed' })).toBe('not_last_extension');
    expect(blockWith({ appliedAt: null })).toBeNull();
    expect(blockWith({ status: 'refunded' })).toBeNull();
    expect(blockWith({ periodStart: target.periodStart })).toBeNull();
  });

  it('RN05 - a publicação não leva a extensão paga e não aplicada, e a comissão do que não entra fica de fora', () => {
    const applied = payment({ id: 'a' });
    const unapplied = payment({ id: 'b', periodStart: '2027-05-14', appliedAt: null });
    const state = wedding({
      payments: [publication, applied, unapplied],
      commissions: [
        commission({ amountCents: 6742 }),
        commission({ paymentId: 'a', referrerId: 'r2', referrerName: 'Bruno', amountCents: 1740 }),
        commission({ paymentId: 'b', referrerId: 'r3', referrerName: 'Caio', amountCents: 900 }),
      ],
    });
    const all = refundSituation({ paymentId: 'pub', wedding: state }).refundPreview!;
    expect(all.items.map((line) => line.code)).toEqual(['P-pub', 'P-a']);
    expect(all.commissions.map((line) => line.referrerName)).toEqual(['Bruno', 'Juliana Prado']);
    const only = refundSituation({ paymentId: 'a', wedding: state }).refundPreview!;
    expect(only.commissions).toEqual([
      { referrerName: 'Bruno', referrerNameAccountDeleted: false, totalCents: 1740, paidCents: 0 },
    ]);
  });
});
