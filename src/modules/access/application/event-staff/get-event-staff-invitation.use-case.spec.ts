import type { EventStaffStore } from '@/modules/access/application/ports/event-staff-store.port';
import type { InvitationTokens } from '@/modules/access/application/ports/invitation-tokens.port';
import type { IpFailureLimit } from '@/shared/rate-limit/ip-failure-limit';
import { GetEventStaffInvitation } from './get-event-staff-invitation.use-case';

describe('GetEventStaffInvitation', () => {
  // No banco só o casamento expurgado fica sem fuso, por isso o caso é daqui.
  it('decisão 468 - o casamento sem fuso sai no de São Paulo, o mesmo da janela', async () => {
    const store = {
      invitationByToken: () =>
        Promise.resolve({
          id: 'access',
          weddingId: 'wedding',
          email: 'carla@kore.local',
          status: 'pending',
          expiresAt: new Date('2027-03-01T00:00:00Z'),
          revokedAt: null,
          inviterName: 'Juliana Prado',
          eventDate: new Date('2027-02-20T00:00:00Z'),
          timezone: null,
          city: 'Campinas',
          state: 'SP',
          partnerNames: ['Ana', 'Marcos'],
        }),
    } as unknown as EventStaffStore;
    const useCase = new GetEventStaffInvitation(
      store,
      { hash: () => 'hash' } as unknown as InvitationTokens,
      'terms',
      'confidentiality',
      { isBlocked: () => Promise.resolve(false) } as unknown as IpFailureLimit,
    );

    const view = await useCase.execute({
      token: 'token',
      sessionUserId: null,
      ip: '127.0.0.1',
      now: new Date('2027-02-01T00:00:00Z'),
    });

    expect(view.wedding.timezone).toBe('America/Sao_Paulo');
    expect(view.window?.start).toEqual(new Date('2027-02-19T03:00:00Z'));
  });
});
