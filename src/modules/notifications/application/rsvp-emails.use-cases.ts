import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { EMAIL_SENDER, type EmailSender } from '@/shared/email/application/email-sender.port';
import { localDate } from '@/shared/kernel/time/local-date';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  DIGEST_HOUR,
  IMMEDIATE_WINDOW_MS,
  combinedDigestEmail,
  digestEmail,
  giftDigestEmail,
  immediateEmail,
  immediateGiftEmail,
  pendingGifts,
  type EmailGift,
  type GiftEmailContext,
  plannerImmediateEmail,
  localHour,
  newestAt,
  pendingGroups,
  type EmailContext,
} from '@/modules/notifications/infrastructure/mail/templates/notification-email';
import {
  NOTIFICATION_EMAIL_STORE,
  type EmailStateChange,
  type EmailTopic,
  type LockedEmailState,
  type NotificationEmailStore,
} from './ports/notification-email-store.port';

const logger = new Logger('RsvpEmails');

/** O caminho da tela Configurações › Notificações no app (o link direto do rodapé, R8-9). */
export const NOTIFICATION_SETTINGS_PATH = '/app/configuracoes/notificacoes';
/** As Configurações › Notificações da cerimonialista (Cadastro e perfil RN07). */
export const PLANNER_NOTIFICATION_SETTINGS_PATH = '/cerimonialista/configuracoes/notificacoes';

/** A tela Informados do casal (Presentes informados RN11; decisão 381(11)). */
export const DECLARED_GIFTS_PATH = '/app/presentes/informados';

/** A tela Comissões do app da cerimonialista (Comissões do indicador RN07). */
export const PLANNER_COMMISSIONS_PATH = '/cerimonialista/comissoes';

/**
 * Como o e-mail sai: `immediate` é o job do "Na hora"; `catch_up` é a rede de
 * segurança da rotina de 15 minutos para o "Na hora" que se perdeu; `digest`
 * é o Resumo diário às 20h no fuso do casamento.
 */
export type EmailMode = 'immediate' | 'catch_up' | 'digest';

export type SendResult = { kind: 'sent' } | { kind: 'skipped' } | { kind: 'later'; at: Date };

/**
 * Os e-mails das respostas (E-mail e push RN01 a RN06 e RN09) e dos presentes
 * informados (Presentes informados RN11), do lado do worker. Na hora de mandar, confere de novo o vínculo e a preferência. O
 * e-mail leva os grupos com `at > emailedThrough`, e o cursor avança só
 * depois de o servidor de e-mail aceitar, na mesma transação do estado.
 */
@Injectable()
export class RsvpEmails {
  private readonly appUrl: string;

  constructor(
    @Inject(NOTIFICATION_EMAIL_STORE) private readonly store: NotificationEmailStore,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' }).replace(/\/+$/, '');
  }

  /**
   * Quando a notificação nasce ou soma (RN03): para quem está em "Na hora",
   * agora se o último foi há mais de 15 minutos (ou nunca); senão, 15 minutos
   * depois do último. Nulo: a pessoa não está em "Na hora".
   */
  async immediateAt({
    userId,
    weddingId,
    type = 'rsvp',
    now,
  }: {
    userId: string;
    weddingId: string;
    /** As respostas ou os presentes, cada um com a própria janela. */
    type?: EmailTopic;
    now: Date;
  }): Promise<Date | null> {
    const { frequency, lastImmediateAt } = await this.store.peek({
      userId,
      weddingId,
      topic: type,
    });
    if (frequency !== 'immediate') return null;
    const next = lastImmediateAt ? lastImmediateAt.getTime() + IMMEDIATE_WINDOW_MS : 0;
    return new Date(Math.max(now.getTime(), next));
  }

  async send({
    userId,
    weddingId,
    mode,
    type = 'rsvp',
    now,
  }: {
    userId: string;
    weddingId: string;
    mode: EmailMode;
    /** O "Na hora" e a rede de segurança de qual aviso; o Resumo leva os dois. */
    type?: EmailTopic;
    now: Date;
  }): Promise<SendResult> {
    let result: SendResult = { kind: 'skipped' };
    await this.store.withLockedState({
      userId,
      weddingId,
      work: async (state) => {
        // Casamento bloqueado RN06: nada sai, e o cursor não anda (retoma no desbloqueio).
        if (!state.member || state.blocked) return null;
        const change =
          mode === 'digest'
            ? await this.digest({ state, now })
            : type === 'gift'
              ? await this.immediateGifts({ state, mode, now })
              : await this.immediateResponses({ state, weddingId, mode, now });
        if (!change) return null;
        if ('later' in change) {
          result = { kind: 'later', at: change.later };
          return null;
        }
        result = { kind: 'sent' };
        return change;
      },
    });
    return result;
  }

  private context({ state }: { state: LockedEmailState }): EmailContext {
    return {
      to: state.email,
      firstName: state.firstName,
      groups: pendingGroups({ payloads: state.payloads, emailedThrough: state.emailedThrough }),
      totals: state.totals,
      guestsUrl: `${this.appUrl}/app/convidados`,
      settingsUrl: `${this.appUrl}${NOTIFICATION_SETTINGS_PATH}`,
    };
  }

  /**
   * Os presentes que esperam o e-mail: os que ainda valem vão no texto; o
   * cursor passa por todos, para o oculto não voltar no envio seguinte (RN07).
   */
  private gifts({ state }: { state: LockedEmailState }): {
    shown: EmailGift[];
    omitted: number;
    newest: Date | null;
  } {
    const pending = pendingGifts({
      payloads: state.gifts.payloads,
      emailedThrough: state.gifts.emailedThrough,
    });
    return {
      shown: pending.filter((gift) => state.gifts.activeIds.has(gift.declaredGiftId)),
      omitted: state.gifts.omitted,
      newest: pending.length > 0 ? newestAt({ groups: pending }) : null,
    };
  }

  private giftContext({
    state,
    gifts,
  }: {
    state: LockedEmailState;
    gifts: readonly EmailGift[];
  }): GiftEmailContext {
    return {
      to: state.email,
      firstName: state.firstName,
      gifts,
      giftsUrl: `${this.appUrl}${DECLARED_GIFTS_PATH}`,
      settingsUrl: `${this.appUrl}${NOTIFICATION_SETTINGS_PATH}`,
    };
  }

  /**
   * O Resumo diário às 20h (RN04; Presentes informados RN11): um por casamento
   * por dia, com o que a pessoa escolheu receber no resumo.
   */
  private async digest({
    state,
    now,
  }: {
    state: LockedEmailState;
    now: Date;
  }): Promise<EmailStateChange | null> {
    // A cerimonialista recebe o Resumo agrupado por pessoa (PlannerDigest), não
    // um por casamento (Notificações da cerimonialista RN07).
    if (state.role === 'planner') return null;
    const today = localDate({ at: now, timezone: state.timezone });
    if (
      localHour({ at: now, timezone: state.timezone }) < DIGEST_HOUR ||
      state.lastDigestDate === today
    )
      return null;
    const context = this.context({ state });
    const groups = state.frequency === 'daily' ? context.groups : [];
    const gifts = this.gifts({ state });
    const shown = state.gifts.frequency === 'daily' ? gifts.shown : [];
    if (groups.length === 0 && shown.length === 0) return null;
    const omitted = shown.length > 0 ? gifts.omitted : 0;
    const giftContext = { ...this.giftContext({ state, gifts: shown }), omitted };
    await this.sender.send({
      message:
        shown.length === 0
          ? digestEmail({ context })
          : groups.length === 0
            ? giftDigestEmail({ context: giftContext })
            : combinedDigestEmail({
                context,
                gifts: shown,
                omitted,
                giftsUrl: giftContext.giftsUrl,
              }),
    });
    return {
      lastDigestDate: today,
      ...(groups.length > 0 ? { emailedThrough: newestAt({ groups }) } : {}),
      ...(shown.length > 0 ? { giftEmailedThrough: gifts.newest! } : {}),
    };
  }

  private async immediateResponses({
    state,
    weddingId,
    mode,
    now,
  }: {
    state: LockedEmailState;
    weddingId: string;
    mode: 'immediate' | 'catch_up';
    now: Date;
  }): Promise<EmailStateChange | { later: Date } | null> {
    const context = this.context({ state });
    const { groups } = context;
    if (groups.length === 0 || state.frequency !== 'immediate') return null;
    const later = this.notBefore({ lastImmediateAt: state.lastImmediateAt, now });
    if (later) return { later };
    // A rede de segurança só manda o que esperou mais de 15 minutos.
    if (mode === 'catch_up' && Date.parse(groups[0].at) > now.getTime() - IMMEDIATE_WINDOW_MS)
      return null;
    await this.sender.send({
      message:
        state.role === 'planner'
          ? plannerImmediateEmail({
              context: {
                to: state.email,
                firstName: state.firstName,
                partnerNames: state.partnerNames,
                groupCount: groups.length,
                totals: state.totals,
                weddingUrl: `${this.appUrl}/cerimonialista/casamentos/${weddingId}`,
                settingsUrl: `${this.appUrl}${PLANNER_NOTIFICATION_SETTINGS_PATH}`,
              },
            })
          : immediateEmail({ context }),
    });
    return { emailedThrough: newestAt({ groups }), lastImmediateAt: now };
  }

  private async immediateGifts({
    state,
    mode,
    now,
  }: {
    state: LockedEmailState;
    mode: 'immediate' | 'catch_up';
    now: Date;
  }): Promise<EmailStateChange | { later: Date } | null> {
    const { shown, newest } = this.gifts({ state });
    if (shown.length === 0 || state.gifts.frequency !== 'immediate') return null;
    const later = this.notBefore({ lastImmediateAt: state.gifts.lastImmediateAt, now });
    if (later) return { later };
    if (mode === 'catch_up' && Date.parse(shown[0].at) > now.getTime() - IMMEDIATE_WINDOW_MS)
      return null;
    await this.sender.send({
      message: immediateGiftEmail({ context: this.giftContext({ state, gifts: shown }) }),
    });
    return { giftEmailedThrough: newest!, giftLastImmediateAt: now };
  }

  /**
   * A rotina de 15 minutos (RN04): o Resumo diário de quem passou das 20h e a
   * rede de segurança do "Na hora". A falha de um envio fica no log e não para
   * os outros; o próximo envio leva o que faltou.
   */
  async sweep({
    now,
    weddingId: only,
  }: {
    now: Date;
    /** Recorta a rodada a um casamento (o teste). */
    weddingId?: string;
  }): Promise<{ sent: number; failed: number }> {
    let sent = 0;
    let failed = 0;
    const failures: { userId: string; weddingId: string }[] = [];
    for (const { userId, weddingId } of await this.store.candidates({ weddingId: only })) {
      for (const [mode, type] of [
        ['digest', 'rsvp'],
        ['catch_up', 'rsvp'],
        ['catch_up', 'gift'],
      ] as const) {
        try {
          if ((await this.send({ userId, weddingId, mode, type, now })).kind === 'sent') sent++;
        } catch (error) {
          failed++;
          failures.push({ userId, weddingId });
          logger.warn(`E-mail de respostas falhou (${(error as Error).name}).`);
          await this.recordFailure({ userId, weddingId });
        }
      }
    }
    // Sem novidade, sem resumo, e o dia fica fechado (RN04; decisão 246).
    await this.store.closeQuietDigests({ now, skip: failures, weddingId: only });
    return { sent, failed };
  }

  /** Depois das tentativas: o log só com ids (RN06); o cursor não avançou. */
  async recordFailure({ userId, weddingId }: { userId: string; weddingId: string }): Promise<void> {
    await this.log.record({
      entry: {
        action: 'notification.email_failed',
        actorKind: 'system',
        weddingId,
        entityType: 'user',
        entityId: userId,
      },
    });
  }

  private notBefore({
    lastImmediateAt,
    now,
  }: {
    lastImmediateAt: Date | null;
    now: Date;
  }): Date | null {
    if (!lastImmediateAt) return null;
    const next = lastImmediateAt.getTime() + IMMEDIATE_WINDOW_MS;
    return next > now.getTime() ? new Date(next) : null;
  }
}
