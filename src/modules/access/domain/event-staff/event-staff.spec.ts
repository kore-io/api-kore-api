import {
  eventStaffState,
  staffOnlySessionEnded,
  countsTowardsLimit,
  eventStaffSituation,
  eventWindow,
  inviteDeadline,
  inviteExpiresAt,
  maskInvitedEmail,
  windowEnded,
} from './event-staff';

const at = (iso: string) => new Date(iso);
const window = eventWindow({
  eventDate: at('2026-11-14T00:00:00Z'),
  timezone: 'America/Sao_Paulo',
})!;

describe('Equipe do evento', () => {
  it('RN05 - da véspera às 00:00 ao dia seguinte às 12:00, no fuso do casamento', () => {
    expect(window).toEqual({
      start: at('2026-11-13T03:00:00Z'),
      end: at('2026-11-15T15:00:00Z'),
    });
    expect(eventWindow({ eventDate: null, timezone: null })).toBeNull();
    expect(windowEnded({ window, now: at('2026-11-15T14:59:59Z') })).toBe(false);
    expect(windowEnded({ window, now: at('2026-11-15T15:00:00Z') })).toBe(true);
  });

  it('RN04 - o convite vale até o fim da janela ou 30 dias, o que vier antes', () => {
    const early = inviteDeadline({ now: at('2026-09-01T12:00:00Z') });
    expect(inviteExpiresAt({ expiresAt: early, window })).toEqual(at('2026-10-01T12:00:00Z'));
    const late = inviteDeadline({ now: at('2026-11-10T12:00:00Z') });
    expect(inviteExpiresAt({ expiresAt: late, window })).toEqual(window.end);
    expect(inviteExpiresAt({ expiresAt: late, window: null })).toEqual(late);
  });

  it('RN03 - contam o aceito na janela e o pendente não vencido', () => {
    const now = at('2026-11-14T12:00:00Z');
    const after = at('2026-11-16T12:00:00Z');
    const situation = (status: 'pending' | 'accepted', expiresAt: Date) =>
      eventStaffSituation({ status, expiresAt, window, now });
    const pending = situation('pending', at('2026-12-01T00:00:00Z'));
    const expired = situation('pending', at('2026-11-01T00:00:00Z'));
    expect([pending, expired]).toEqual(['pending', 'expired']);
    expect(countsTowardsLimit({ situation: pending, window, now })).toBe(true);
    expect(countsTowardsLimit({ situation: expired, window, now })).toBe(false);
    expect(countsTowardsLimit({ situation: 'accepted', window, now })).toBe(true);
    expect(countsTowardsLimit({ situation: 'accepted', window, now: after })).toBe(false);
    expect(countsTowardsLimit({ situation: 'accepted', window: null, now: after })).toBe(true);
  });

  it('410(6) - o e-mail convidado mascarado', () => {
    expect(maskInvitedEmail({ email: 'maria.souza@gmail.com' })).toBe('m***@gmail.com');
  });
});

// Casamento em 14/11/2026 em São Paulo: janela de 13/11 00:00 a 15/11 12:00.
const window14 = eventWindow({
  eventDate: new Date('2026-11-14T00:00:00Z'),
  timezone: 'America/Sao_Paulo',
});
const brt = (iso: string) => new Date(`${iso}-03:00`);

describe('eventStaffState (decisão 407(2))', () => {
  it.each([
    ['2026-11-12T23:59:59', false, 'upcoming'],
    ['2026-11-13T00:00:00', false, 'open'],
    ['2026-11-15T11:59:59', false, 'open'],
    ['2026-11-15T12:00:00', false, null],
    ['2026-11-01T10:00:00', true, 'suspended'],
    ['2026-11-14T10:00:00', true, 'suspended'],
    ['2026-11-15T12:00:00', true, null],
  ])('RN05 - em %s, suspenso=%s: %s', (now, suspended, expected) => {
    expect(eventStaffState({ window: window14, suspended, now: brt(now) })).toBe(expected);
  });

  it('RN05 - sem data não há janela: o acesso fica por vir', () => {
    expect(eventStaffState({ window: null, suspended: false, now: new Date() })).toBe('upcoming');
  });
});

describe('staffOnlySessionEnded (EE RN05; decisão 461)', () => {
  const login = brt('2026-11-14T10:00:00');
  const after = brt('2026-11-16T10:00:00');
  const ended = (
    accesses: Parameters<typeof staffOnlySessionEnded>[0]['accesses'],
    authenticatedAt = login,
    now = after,
  ) => staffOnlySessionEnded({ accesses, authenticatedAt, now });

  it('EE RN05 - a janela acabou depois do login: a sessão cai', () => {
    expect(ended([{ window: window14, revokedAt: null }])).toBe(true);
  });

  it('461(2) - o login depois do fim da janela não cai', () => {
    expect(ended([{ window: window14, revokedAt: null }], brt('2026-11-15T12:00:01'))).toBe(false);
  });

  it('461(1) - a remoção depois do login derruba; o login depois dela não', () => {
    const revoked = [{ window: window14, revokedAt: brt('2026-11-14T11:00:00') }];
    expect(ended(revoked, login, brt('2026-11-14T11:00:01'))).toBe(true);
    expect(ended(revoked, brt('2026-11-14T12:00:00'), brt('2026-11-14T12:00:01'))).toBe(false);
  });

  it('461(1) - removido depois de a janela acabar: vale o fim da janela', () => {
    const late = [{ window: window14, revokedAt: brt('2026-11-20T10:00:00') }];
    expect(ended(late, brt('2026-11-17T10:00:00'), brt('2026-11-21T10:00:00'))).toBe(false);
  });

  it('461(1) - conta o último que acabou', () => {
    const accesses = [
      { window: window14, revokedAt: brt('2026-11-01T10:00:00') },
      { window: window14, revokedAt: null },
    ];
    expect(ended(accesses)).toBe(true);
  });

  it.each([
    ['por vir ou aberto', { window: window14, revokedAt: null }, brt('2026-11-14T11:00:00')],
    ['sem data', { window: null, revokedAt: null }, after],
  ])('461(3) - com um acesso %s, nada muda', (_, alive, now) => {
    const gone = { window: window14, revokedAt: brt('2026-11-14T10:30:00') };
    expect(ended([gone, alive], login, now)).toBe(false);
  });

  it('EE RN05 - quem nunca foi equipe não é afetado', () => {
    expect(ended([])).toBe(false);
  });
});
