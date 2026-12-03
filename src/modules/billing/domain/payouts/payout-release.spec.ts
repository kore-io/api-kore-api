import {
  canRetryPayout,
  heldBy,
  releaseAmountCents,
  releaseBlockReason,
  releaseRefusal,
} from './payout-release';

const base = {
  referrerStatus: 'active',
  pendingPixKey: false,
  commissions: [{ status: 'available', amountCents: 9000 }],
  adjustmentsCents: 0,
  minimumCents: 5000,
};

describe('Liberar o repasse (Backoffice - cobrança RN09; decisão 424(4))', () => {
  it('RN09 - a ordem das recusas: cadastro bloqueado, troca de chave, comissão retida, mínimo', () => {
    const all = {
      ...base,
      referrerStatus: 'blocked',
      pendingPixKey: true,
      commissions: [{ status: 'held', amountCents: 9000 }],
    };
    expect(releaseRefusal(all)).toEqual({ result: 'referrer_blocked' });
    expect(releaseRefusal({ ...all, referrerStatus: 'active' })).toEqual({
      result: 'pix_key_change_pending',
    });
    expect(releaseRefusal({ ...all, referrerStatus: 'active', pendingPixKey: false })).toEqual({
      result: 'still_held',
    });
    expect(releaseRefusal({ ...base, commissions: [] })).toEqual({
      result: 'below_minimum',
      amountCents: 0,
      minimumCents: 5000,
    });
    expect(releaseRefusal(base)).toBeNull();
  });

  it('RN09 - o valor: sem as estornadas e bloqueadas, com os ajustes; no mínimo, libera', () => {
    const commissions = [
      { status: 'available', amountCents: 6000 },
      { status: 'pending', amountCents: 500 },
      { status: 'reversed', amountCents: 9000 },
      { status: 'blocked', amountCents: 9000 },
    ];
    expect(releaseAmountCents({ commissions, adjustmentsCents: -1500 })).toBe(5000);
    expect(releaseRefusal({ ...base, commissions, adjustmentsCents: -1500 })).toBeNull();
    expect(releaseRefusal({ ...base, commissions, adjustmentsCents: -1501 })?.result).toBe(
      'below_minimum',
    );
  });

  it('RN09 - o nome do motivo na fila', () => {
    expect(releaseBlockReason({ result: 'still_held' })).toBe('held');
    expect(releaseBlockReason({ result: 'pix_key_change_pending' })).toBe('pix_key_change');
  });

  it('RN09 (decisão 355(1)) - o Tentar o Pix de novo só no em processamento com a falha aberta', () => {
    expect(canRetryPayout({ status: 'processing', openFailedAlert: true })).toBe(true);
    expect(canRetryPayout({ status: 'processing', openFailedAlert: false })).toBe(false);
    expect(canRetryPayout({ status: 'requested', openFailedAlert: true })).toBe(false);
  });

  it('RN09 (decisão 424) - por que a comissão está retida, pelo pagamento', () => {
    expect(heldBy('refund_requested')).toBe('refund');
    expect(heldBy('refunded')).toBe('refund');
    expect(heldBy('disputed')).toBe('dispute');
    expect(heldBy('paid')).toBeNull();
  });
});
