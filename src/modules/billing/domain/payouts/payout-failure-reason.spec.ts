import { prevailingStuckReason } from './payout-failure-reason';

describe('prevailingStuckReason (Repasse RN05; decisão 516(4))', () => {
  it.each([
    [null, 'pix_key_unavailable', 'pix_key_unavailable'],
    ['pix_key_unavailable', 'gateway_unavailable', 'gateway_unavailable'],
    ['pix_key_unavailable', 'transfer_not_found', 'transfer_not_found'],
    ['transfer_not_found', 'gateway_unavailable', 'gateway_unavailable'],
    ['gateway_unavailable', 'pix_key_unavailable', 'gateway_unavailable'],
    ['gateway_unavailable', 'transfer_not_found', 'gateway_unavailable'],
    ['transfer_not_found', 'pix_key_unavailable', 'transfer_not_found'],
    ['gateway_unavailable', 'gateway_unavailable', 'gateway_unavailable'],
    // Um motivo de falha definitiva não entra na ordem do risco.
    ['pix_key_not_found', 'pix_key_unavailable', 'pix_key_unavailable'],
  ] as const)('gravado %s, novo %s: fica %s', (current, next, expected) => {
    expect(prevailingStuckReason({ current, next, accepted: false })).toBe(expected);
  });

  it.each([
    ['pix_key_unavailable', 'transfer_not_found'],
    ['transfer_not_found', 'transfer_not_found'],
    ['gateway_unavailable', 'gateway_unavailable'],
  ] as const)('517(2) - com o Pix já aceito, %s vira %s', (next, expected) => {
    expect(prevailingStuckReason({ current: null, next, accepted: true })).toBe(expected);
  });
});
