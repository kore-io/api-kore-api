import { Inject, Injectable } from '@nestjs/common';
import {
  ACCESS_IP_LOG_WRITER,
  type AccessIpLogWriter,
} from '@/modules/logs/application/ports/access-ip-log-writer.port';
import { warnAccessIpNotRecorded } from '@/modules/logs/application/warn-access-ip-not-recorded';
import {
  PRODUCT_EVENT_RECORDER,
  type ProductEventRecorder,
} from '@/modules/product-events/application/ports/product-event-recorder.port';
import { UserBlockedError } from '@/modules/access/domain/access.errors';
import { EmailReservedError } from '@/modules/access/domain/account/email-change';
import type { AuthMethod } from '@/modules/access/domain/sessions/authenticated-session';
import {
  loginNextStep,
  type LoginNext,
  type LoginOrigin,
} from '@/modules/access/domain/login/login-next-step';
import {
  PROFILE_DIRECTORY,
  type ProfileDirectory,
} from '@/modules/access/application/ports/profile-directory.port';
import {
  USER_ACCOUNTS,
  type UserAccounts,
} from '@/modules/access/application/ports/user-accounts.port';
import { StartSession } from '@/modules/access/application/sessions/start-session.use-case';

/** A rota que completa cada login, para o aviso do log de IP. */
const LOGIN_ROUTES: Record<AuthMethod, string> = {
  email: 'POST /v1/auth/login-challenges/verify',
  google: 'GET /v1/auth/google/callback',
};

export interface CompletedLogin {
  user: { id: string; email: string; isNew: boolean };
  next: LoginNext;
  session: { token: string; expiresAt: Date };
}

/**
 * Depois de o e-mail ser confirmado (código, botão ou Google): cria a conta se
 * não existir (RN06; o endereço reservado por uma troca de e-mail não cria,
 * Conta RN03), recusa usuário que não está ativo (RN11), abre a sessão (RN08),
 * guarda o IP real do login (decisão 116) e decide o próximo passo (RN06, RN14).
 */
@Injectable()
export class CompleteLogin {
  constructor(
    @Inject(USER_ACCOUNTS) private readonly accounts: UserAccounts,
    @Inject(PROFILE_DIRECTORY) private readonly profiles: ProfileDirectory,
    @Inject(ACCESS_IP_LOG_WRITER) private readonly ipLog: AccessIpLogWriter,
    @Inject(PRODUCT_EVENT_RECORDER) private readonly productEvents: ProductEventRecorder,
    private readonly startSession: StartSession,
  ) {}

  async execute({
    email,
    method,
    providerSubject,
    staffDomain = null,
    origin,
    ip,
    userAgent,
    now,
  }: {
    email: string;
    method: AuthMethod;
    providerSubject: string;
    /** O hd verificado do Google (RN01 do Backoffice); nulo no login por código. */
    staffDomain?: string | null;
    origin: LoginOrigin;
    ip: string | null;
    userAgent?: string;
    now: Date;
  }): Promise<CompletedLogin> {
    const { account, created } = await this.accounts.createOrGet({ email, now });
    if (created) {
      await this.productEvents.record({
        event: { name: 'conta_criada', props: { origem: origin, metodo: method } },
        occurredAt: now,
      });
    }
    // Só a conta ativa entra: um status novo não passa por omissão.
    if (account.status !== 'active') throw new UserBlockedError();

    await this.accounts.ensureIdentity({ userId: account.id, provider: method, providerSubject });
    await this.accounts.recordLogin({
      userId: account.id,
      now,
      provenEmail: method === 'email' ? email : null,
    });
    const session = await this.startSession.execute({
      userId: account.id,
      now,
      authMethod: method,
      staffDomain,
      userAgent,
    });
    // Uma troca de e-mail que valeu no meio do login derruba esta sessão: o
    // endereço agora está reservado pelo Cancelar (Conta RN02 e RN03).
    const kept = await this.accounts.keepLoginIfEmailUnchanged({
      userId: account.id,
      email,
      sessionId: session.sessionId,
      provider: method,
      providerSubject,
      now,
    });
    if (!kept) throw new EmailReservedError();
    if (ip) {
      await this.ipLog.record({
        entry: { action: 'login', ip, occurredAt: now, actorKind: 'user', actorUserId: account.id },
      });
    } else {
      warnAccessIpNotRecorded({ route: LOGIN_ROUTES[method] });
    }

    const profiles = await this.profiles.listProfiles({ userId: account.id });
    return {
      user: { id: account.id, email: account.email, isNew: created },
      next: loginNextStep({ origin, profileCount: profiles.length }),
      session: { token: session.token, expiresAt: session.expiresAt },
    };
  }
}
