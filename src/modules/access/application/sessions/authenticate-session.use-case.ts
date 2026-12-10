import { Inject, Injectable } from '@nestjs/common';
import { SessionExpiredError } from '@/modules/access/domain/access.errors';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  isSessionActive,
  renewedExpiry,
  shouldRenew,
} from '@/modules/access/domain/sessions/session-lifetime';
import {
  SESSION_REPOSITORY,
  type SessionRepository,
} from '@/modules/access/application/ports/session-repository.port';
import {
  SESSION_TOKENS,
  type SessionTokens,
} from '@/modules/access/application/ports/session-token.port';
import {
  OWN_EVENT_STAFF,
  type OwnEventStaff,
} from '@/modules/access/application/ports/own-event-staff.port';
import {
  eventWindow,
  staffOnlySessionEnded,
} from '@/modules/access/domain/event-staff/event-staff';

/**
 * Valida o token do cookie e renova a sessão com o uso (RN08). Sessão
 * vencida ou encerrada: SessionExpiredError (RN10). Usuário bloqueado: as
 * sessões dele não valem (RN11); se uma ainda estiver aberta, é encerrada aqui
 * e a resposta é a mesma de sessão encerrada. O mesmo para quem é só equipe do
 * evento e ficou sem acesso depois de entrar (Equipe do evento RN05).
 */
@Injectable()
export class AuthenticateSession {
  constructor(
    @Inject(SESSION_REPOSITORY) private readonly sessions: SessionRepository,
    @Inject(SESSION_TOKENS) private readonly tokens: SessionTokens,
    @Inject(OWN_EVENT_STAFF) private readonly eventStaff: OwnEventStaff,
  ) {}

  async execute({
    token,
    now,
  }: {
    token: string | undefined;
    now: Date;
  }): Promise<{ session: AuthenticatedSession; renewedUntil: Date | null }> {
    if (!token) throw new SessionExpiredError();
    const record = await this.sessions.findByTokenHash({ tokenHash: this.tokens.hash({ token }) });
    if (!record || !isSessionActive({ session: record, now })) throw new SessionExpiredError();
    if (record.userStatus === 'blocked') {
      await this.sessions.revoke({ sessionId: record.id, now });
      throw new SessionExpiredError();
    }

    // Quem tem perfil escolhido ou entrou como staff não é só equipe: nem consulta.
    if (record.activeProfile === null && record.staffDomain === null) {
      const history = await this.eventStaff.staffOnlyHistory({ userId: record.userId });
      const accesses = history.map((access) => ({
        window: eventWindow(access),
        revokedAt: access.revokedAt,
      }));
      if (staffOnlySessionEnded({ accesses, authenticatedAt: record.authenticatedAt, now })) {
        await this.sessions.revoke({ sessionId: record.id, now });
        throw new SessionExpiredError();
      }
    }

    let renewedUntil: Date | null = null;
    if (shouldRenew({ session: record, now })) {
      renewedUntil = renewedExpiry({ now });
      await this.sessions.renew({ sessionId: record.id, now, expiresAt: renewedUntil });
    }

    return {
      session: {
        sessionId: record.id,
        userId: record.userId,
        authenticatedAt: record.authenticatedAt,
        authMethod: record.authMethod,
        activeProfile: record.activeProfile,
        staffDomain: record.staffDomain,
        supportSessionId: record.supportSessionId,
      },
      renewedUntil,
    };
  }
}
