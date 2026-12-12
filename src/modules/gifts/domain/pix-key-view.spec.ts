import { keyInForce, pendingRequest, pixKeyHistory, type PixKeyRecord } from './pix-key-view';

const at = (iso: string) => new Date(`2026-09-${iso}:00Z`);

function row(id: string, data: Partial<PixKeyRecord>): PixKeyRecord {
  return {
    id,
    createdAt: at('01T10:00'),
    keyType: 'email',
    kind: 'first',
    keyMasked: `${id}***`,
    holderName: 'Ana',
    city: 'Campinas',
    status: 'active',
    requestedByUserId: 'u',
    confirmExpiresAt: null,
    activeFrom: at('01T10:05'),
    canceledAt: null,
    cancelReason: null,
    activationCause: null,
    ...data,
  };
}

const first = row('first', {});
const change = row('change', {
  createdAt: at('27T10:00'),
  kind: 'change',
  status: 'pending_activation',
  activeFrom: at('29T17:00'),
});

describe('A chave em vigor e o histórico (Chave Pix do casal RN07 e RN15)', () => {
  it('RN07 - na carência vale a antiga; na hora marcada, a nova, antes de a rotina gravar', () => {
    const rows = [first, change];
    const before = at('29T16:59');
    expect(keyInForce({ rows, now: before })?.id).toBe('first');
    expect(pendingRequest({ rows, now: before })?.id).toBe('change');
    const due = at('29T17:00');
    expect(keyInForce({ rows, now: due })?.id).toBe('change');
    expect(pendingRequest({ rows, now: due })).toBeNull();
  });

  it('RN07 - o pedido com o link vencido não conta como pendência nem como chave', () => {
    const waiting = row('waiting', {
      kind: 'first',
      status: 'pending_confirmation',
      activeFrom: null,
      confirmExpiresAt: at('27T10:30'),
    });
    expect(pendingRequest({ rows: [waiting], now: at('27T10:29') })?.id).toBe('waiting');
    expect(pendingRequest({ rows: [waiting], now: at('27T10:30') })).toBeNull();
    expect(keyInForce({ rows: [waiting], now: at('27T10:29') })).toBeNull();
    expect(pixKeyHistory({ rows: [waiting], now: at('27T10:30') })).toEqual([]);
  });

  it('RN15 - o histórico não mostra o pedido expirado e traz a chave antiga de cada um', () => {
    const expired = row('expired', {
      createdAt: at('10T10:00'),
      kind: 'change',
      status: 'canceled',
      activeFrom: null,
      cancelReason: 'expired',
    });
    const canceled = row('canceled', {
      createdAt: at('20T10:00'),
      kind: 'change',
      status: 'canceled',
      // Confirmada e cancelada na carência: nunca valeu.
      activeFrom: at('22T10:00'),
      cancelReason: 'link',
    });

    const history = pixKeyHistory({
      rows: [first, expired, canceled, change],
      now: at('28T00:00'),
    });

    expect(
      history.map(({ id, effectiveStatus, previousKeyMasked }) => [
        id,
        effectiveStatus,
        previousKeyMasked,
      ]),
    ).toEqual([
      ['change', 'pending_activation', 'first***'],
      ['canceled', 'canceled', 'first***'],
      ['first', 'active', null],
    ]);
  });

  it('RN07 e RN15 - passada a carência, o histórico já mostra a nova ativa e a antiga substituída', () => {
    const history = pixKeyHistory({ rows: [first, change], now: at('30T00:00') });
    expect(history.map(({ id, effectiveStatus }) => [id, effectiveStatus])).toEqual([
      ['change', 'active'],
      ['first', 'replaced'],
    ]);
  });
});
