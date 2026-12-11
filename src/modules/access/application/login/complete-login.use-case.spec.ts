import { Logger } from '@nestjs/common';
import type { AccessIpLogWriter } from '@/modules/logs/application/ports/access-ip-log-writer.port';
import type { ProductEventRecorder } from '@/modules/product-events/application/ports/product-event-recorder.port';
import { UserBlockedError } from '@/modules/access/domain/access.errors';
import { EmailReservedError } from '@/modules/access/domain/account/email-change';
import { CompleteLogin } from './complete-login.use-case';
import type { ProfileDirectory } from '@/modules/access/application/ports/profile-directory.port';
import type {
  UserAccount,
  UserAccounts,
} from '@/modules/access/application/ports/user-accounts.port';
import type { StartSession } from '@/modules/access/application/sessions/start-session.use-case';

const now = new Date('2026-11-05T13:00:00.000Z');

function build({ account, created }: { account: UserAccount; created: boolean }) {
  const accounts: jest.Mocked<UserAccounts> = {
    findByEmail: jest.fn(),
    createOrGet: jest.fn().mockResolvedValue({ account, created }),
    ensureIdentity: jest.fn().mockResolvedValue(undefined),
    recordLogin: jest.fn().mockResolvedValue(undefined),
    keepLoginIfEmailUnchanged: jest.fn().mockResolvedValue(true),
  };
  const profiles: ProfileDirectory = {
    listProfiles: jest.fn().mockResolvedValue([]),
    overview: jest.fn(),
  };
  const ipLog = { record: jest.fn().mockResolvedValue(undefined) } satisfies AccessIpLogWriter;
  const productEvents = {
    record: jest.fn().mockResolvedValue(undefined),
  } satisfies ProductEventRecorder;
  const startSession = {
    execute: jest.fn().mockResolvedValue({ token: 'tok', expiresAt: now, sessionId: 's1' }),
  } as unknown as jest.Mocked<StartSession>;
  return {
    useCase: new CompleteLogin(accounts, profiles, ipLog, productEvents, startSession),
    accounts,
    ipLog,
    productEvents,
    startSession,
  };
}

const input = {
  email: 'novo@kore.local',
  method: 'email' as const,
  providerSubject: 'novo@kore.local',
  origin: 'referral' as const,
  ip: '200.1.2.3',
  now,
};

describe('CompleteLogin', () => {
  it('RN06 - dado um e-mail sem conta, quando entra, então ganha um usuário na hora e registra conta_criada', async () => {
    const { useCase, productEvents } = build({
      account: { id: 'u1', email: 'novo@kore.local', status: 'active' },
      created: true,
    });

    const result = await useCase.execute(input);

    expect(result.user).toEqual({ id: 'u1', email: 'novo@kore.local', isNew: true });
    expect(result.next).toBe('couple_signup');
    expect(productEvents.record).toHaveBeenCalledWith({
      event: { name: 'conta_criada', props: { origem: 'referral', metodo: 'email' } },
      occurredAt: now,
    });
  });

  it('dado um usuário que já existe, quando entra, então não registra conta_criada', async () => {
    const { useCase, productEvents } = build({
      account: { id: 'u1', email: 'ana@kore.local', status: 'active' },
      created: false,
    });

    const result = await useCase.execute({ ...input, email: 'ana@kore.local' });

    expect(result.user.isNew).toBe(false);
    expect(productEvents.record).not.toHaveBeenCalled();
  });

  it('RN08 e decisão 116 - dado um login, quando completa, então abre a sessão com o método e guarda o IP real', async () => {
    const { useCase, startSession, ipLog, accounts } = build({
      account: { id: 'u1', email: 'ana@kore.local', status: 'active' },
      created: false,
    });

    const result = await useCase.execute(input);

    expect(result.session).toEqual({ token: 'tok', expiresAt: now });
    expect(startSession.execute).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', authMethod: 'email' }),
    );
    expect(accounts.ensureIdentity).toHaveBeenCalledWith({
      userId: 'u1',
      provider: 'email',
      providerSubject: 'novo@kore.local',
    });
    expect(ipLog.record).toHaveBeenCalledWith({
      entry: {
        action: 'login',
        ip: '200.1.2.3',
        occurredAt: now,
        actorKind: 'user',
        actorUserId: 'u1',
      },
    });
  });

  it.each([
    ['email' as const, 'POST /v1/auth/login-challenges/verify'],
    ['google' as const, 'GET /v1/auth/google/callback'],
  ])(
    'decisão 453 - dado o login por %s sem IP válido, então não grava o log de IP e avisa a rota e o motivo, sem dado pessoal',
    async (method, route) => {
      const { useCase, ipLog } = build({
        account: { id: 'u1', email: 'ana@kore.local', status: 'active' },
        created: false,
      });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await useCase.execute({ ...input, method, ip: null });

      expect(ipLog.record).not.toHaveBeenCalled();
      expect(warn.mock.calls).toEqual([[`access_ip_log não gravado em ${route}: sem IP válido.`]]);
      warn.mockRestore();
    },
  );

  it('RN11 - dado um usuário bloqueado, quando confirma o código, então não entra e nenhuma sessão é aberta', async () => {
    const { useCase, startSession } = build({
      account: { id: 'u1', email: 'ana@kore.local', status: 'blocked' },
      created: false,
    });

    await expect(useCase.execute(input)).rejects.toThrow(UserBlockedError);
    expect(startSession.execute).not.toHaveBeenCalled();
  });

  it('Conta RN02 - se uma troca de e-mail valeu no meio do login, a sessão cai e o endereço está reservado', async () => {
    const { useCase, accounts } = build({
      account: { id: 'u1', email: 'novo@kore.local', status: 'active' },
      created: false,
    });
    accounts.keepLoginIfEmailUnchanged.mockResolvedValue(false);

    await expect(useCase.execute(input)).rejects.toThrow(EmailReservedError);
    expect(accounts.keepLoginIfEmailUnchanged).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', email: 'novo@kore.local', sessionId: 's1' }),
    );
  });
});
