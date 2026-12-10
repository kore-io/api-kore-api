import {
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
