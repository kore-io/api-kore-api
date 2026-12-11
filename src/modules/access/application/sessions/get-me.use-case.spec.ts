import type { SupportSessionStore } from '@/modules/access/application/ports/support-session.store.port';
import type { AppConfigService } from '@/shared/config/app-config.service';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { GetMe } from './get-me.use-case';
import type { OwnEventStaffAccess } from '@/modules/access/application/ports/own-event-staff.port';
import type { ProfileDirectory } from '@/modules/access/application/ports/profile-directory.port';
import type { UserRepository } from '@/modules/access/application/ports/user-repository.port';

const session: AuthenticatedSession = {
  sessionId: 's1',
  userId: 'u1',
  authenticatedAt: new Date('2026-11-10T00:00:00Z'),
  authMethod: 'email',
  activeProfile: null,
  staffDomain: null,
};

function getMe({
  plannerSignupEnabled = false,
  staffAccesses = [],
}: { plannerSignupEnabled?: boolean; staffAccesses?: OwnEventStaffAccess[] } = {}) {
  const users = {
    findProfileById: jest
      .fn()
      .mockResolvedValue({ id: 'u1', name: 'Ana', email: 'a@x.com', platformRole: 'none' }),
  } satisfies UserRepository;
  const profiles = {
    listProfiles: jest.fn(),
    overview: jest
      .fn()
      .mockResolvedValue({ memberships: [], profiles: ['couple'], planner: null, referrer: null }),
  } satisfies ProfileDirectory;
  const config = { get: () => plannerSignupEnabled } as unknown as AppConfigService;
  const identities = { providers: jest.fn().mockResolvedValue(['email', 'google']) };
  const support = {
    find: jest.fn(),
    coupleWedding: jest.fn(),
  } as unknown as SupportSessionStore;
  const eventStaff = {
    mine: jest.fn().mockResolvedValue(staffAccesses),
    staffOnlyHistory: jest.fn(),
  };
  const emailChanges = { latest: jest.fn().mockResolvedValue(null) };
  const accountDeletions = { current: jest.fn().mockResolvedValue(null) };
  return new GetMe(
    users,
    profiles,
    config,
    identities,
    support,
    eventStaff,
    emailChanges,
    accountDeletions,
  );
}

describe('GetMe (GET /v1/me)', () => {
  it('RN14 - o último perfil do aparelho só vale se ainda for da conta', async () => {
    expect(
      (await getMe().execute({ session, now: new Date(), lastProfileOnDevice: 'couple' }))
        .lastProfileOnDevice,
    ).toBe('couple');
    expect(
      (await getMe().execute({ session, now: new Date(), lastProfileOnDevice: 'planner' }))
        .lastProfileOnDevice,
    ).toBeNull();
  });

  it('decisão 179 - perfil ativo que a conta já não tem vale como nenhum', async () => {
    const me = await getMe().execute({
      session: { ...session, activeProfile: 'planner' },
      now: new Date(),
      lastProfileOnDevice: null,
    });

    expect(me.activeProfile).toBeNull();
    expect(
      (
        await getMe().execute({
          session: { ...session, activeProfile: 'couple' },
          now: new Date(),
          lastProfileOnDevice: null,
        })
      ).activeProfile,
    ).toBe('couple');
  });

  it('Cadastro e perfil RN02 - plannerSignupEnabled diz se o cadastro de cerimonialista está aberto', async () => {
    expect(
      (await getMe().execute({ session, now: new Date(), lastProfileOnDevice: null }))
        .plannerSignupEnabled,
    ).toBe(false);
    expect(
      (
        await getMe({ plannerSignupEnabled: true }).execute({
          session,
          now: new Date(),
          lastProfileOnDevice: null,
        })
      ).plannerSignupEnabled,
    ).toBe(true);
  });

  // No banco só o casamento expurgado fica sem fuso, por isso o caso é daqui.
  it('decisão 468 - o acesso de equipe de casamento sem fuso sai no de São Paulo, o mesmo da janela', async () => {
    const staffAccess = {
      weddingId: 'w1',
      eventDate: new Date('2027-02-20T00:00:00Z'),
      timezone: null,
      city: 'Campinas',
      state: 'SP',
      suspended: false,
      partnerNames: ['Ana', 'Marcos'],
    };

    const me = await getMe({ staffAccesses: [staffAccess] }).execute({
      session,
      now: new Date('2027-02-01T00:00:00Z'),
      lastProfileOnDevice: null,
    });

    expect(me.eventStaffAccesses[0]?.wedding.timezone).toBe('America/Sao_Paulo');
    expect(me.eventStaffAccesses[0]?.window?.start).toEqual(new Date('2027-02-19T03:00:00Z'));
  });

  it('decisão 254 - as formas de entrar vêm só com o provedor', async () => {
    expect(
      (await getMe().execute({ session, now: new Date(), lastProfileOnDevice: null })).identities,
    ).toEqual([{ provider: 'email' }, { provider: 'google' }]);
  });
});
