import type { CommissionNoticeKind } from './ports/push-store.port';
import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { isAllowedPushEndpoint } from '@/modules/notifications/domain/push-endpoint';
import { PLANNER_COMMISSIONS_PATH } from './rsvp-emails.use-cases';
import { PUSH_SENDER, type PushSender } from './ports/push-sender.port';
import { PUSH_STORE, type PushStore, type PushType } from './ports/push-store.port';

/** O serviço de push pediu nova tentativa (429 ou 5xx): o job tenta de novo com espera. */
export class PushRetryError extends Error {
  override name = 'PushRetryError';
}

/** O texto do aviso: só o nome do grupo, sem números nem dado sensível (RN07; Voz). */
/**
 * O push da cerimonialista (Notificações da cerimonialista RN07; Pena): sem
 * nome de convidado nem de grupo; o nome do casal diz de qual casamento é.
 */
export function plannerPushBody({
  count,
  partnerNames,
}: {
  count: number;
  partnerNames: readonly [string, string];
}): string {
  const couple = partnerNames.filter((name) => name.length > 0).join(' e ');
  return count > 1 ? `${count} grupos responderam em ${couple}` : `Novas respostas em ${couple}`;
}

/** O push da comissão disponível, sem valor (Comissões do indicador RN09; Pena). */
export function commissionPushBody({
  partnerNames,
  notice,
}: {
  partnerNames: readonly [string, string];
  notice: CommissionNoticeKind;
}): string {
  if (notice.kind === 'payout_minimum') return 'Seu saldo de comissões chegou ao mínimo do repasse';
  const couple = partnerNames.filter((name) => name.length > 0).join(' e ');
  return notice.total > 1
    ? `Parte da comissão de ${couple} disponível para repasse`
    : `Comissão de ${couple} disponível para repasse`;
}

/** O push do presente informado: sem valor, nome nem mensagem (Presentes informados RN11). */
export const GIFT_PUSH_BODY = 'Novo presente informado';

/** O push da cobrança, sem valor (Publicar e pagar RN13; Pena). */
export const BILLING_PUSH_BODY = 'Pagamento confirmado. O site está no ar';

export function pushBody({
  count,
  firstGroupName,
}: {
  count: number;
  firstGroupName: string | null;
}): string {
  return count === 1 && firstGroupName
    ? `${firstGroupName} respondeu o convite`
    : `${count} grupos responderam`;
}

/**
 * O push da resposta (E-mail e push RN07 a RN09) e o da cobrança (Publicar e
 * pagar RN13, sem valor; decisão 236): sai a cada soma, para cada
 * aparelho da pessoa com o push ligado, com `tag = groupKey` (um aviso por
 * casamento, trocado a cada soma). Confere de novo o vínculo, a preferência e
 * o endpoint; a assinatura de sessão revogada ou vencida, ou que o serviço
 * diz que não existe (404/410), sai.
 */
@Injectable()
export class RsvpPush {
  private readonly url: string;
  private readonly plannerUrl: string;
  private readonly billingUrl: string;
  private readonly commissionsUrl: string;

  constructor(
    @Inject(PUSH_STORE) private readonly store: PushStore,
    @Inject(PUSH_SENDER) private readonly sender: PushSender,
    config: AppConfigService,
  ) {
    const appUrl = config.get({ key: 'APP_URL' }).replace(/\/+$/, '');
    this.url = `${appUrl}/app/notificacoes`;
    // A central da cerimonialista (Notificações da cerimonialista RN05).
    this.plannerUrl = `${appUrl}/cerimonialista/notificacoes`;
    // Cobrança e publicação, aonde o item da central leva (RN13).
    this.billingUrl = `${appUrl}/app/cobranca`;
    // A notificação abre Comissões (Comissões do indicador RN09).
    this.commissionsUrl = `${appUrl}${PLANNER_COMMISSIONS_PATH}`;
  }

  async send({
    userId,
    weddingId,
    type = 'rsvp',
    groupKey,
    now,
  }: {
    userId: string;
    weddingId: string;
    type?: PushType;
    groupKey?: string;
    now: Date;
  }): Promise<{ sent: number }> {
    if (!this.sender.enabled()) return { sent: 0 };
    const recipient = await this.store.recipient({ userId, weddingId, type, groupKey, now });
    if (!recipient.member || !recipient.push || !recipient.notification) return { sent: 0 };
    // Casamento bloqueado RN06: o push das respostas e dos presentes para (o
    // site já está fechado).
    if ((type === 'rsvp' || type === 'gift') && recipient.weddingBlocked) return { sent: 0 };

    const stale = recipient.subscriptions.filter(
      (subscription) =>
        !subscription.sessionActive || !isAllowedPushEndpoint({ endpoint: subscription.endpoint }),
    );
    await this.store.remove({ ids: stale.map((subscription) => subscription.id) });
    const planner = recipient.role === 'planner';
    const billing = type === 'billing';
    const commission = type === 'commission';
    const payload = JSON.stringify({
      title: 'Kore',
      body: commission
        ? commissionPushBody({
            partnerNames: recipient.partnerNames,
            notice: recipient.notification.commission ?? { kind: 'released', total: 1 },
          })
        : billing
          ? BILLING_PUSH_BODY
          : type === 'gift'
            ? GIFT_PUSH_BODY
            : planner
              ? plannerPushBody({
                  count: recipient.notification.count,
                  partnerNames: recipient.partnerNames,
                })
              : pushBody(recipient.notification),
      tag: recipient.notification.groupKey,
      url: commission
        ? this.commissionsUrl
        : billing
          ? this.billingUrl
          : planner
            ? this.plannerUrl
            : this.url,
    });
    const sent: string[] = [];
    const gone: string[] = [];
    let retry = false;
    for (const subscription of recipient.subscriptions) {
      if (stale.includes(subscription)) continue;
      const result = await this.sender.send({ target: subscription, payload });
      if (result === 'sent') sent.push(subscription.id);
      else if (result === 'gone') gone.push(subscription.id);
      else retry = true;
    }
    await this.store.remove({ ids: gone });
    await this.store.markSuccess({ ids: sent, now });
    if (retry) throw new PushRetryError();
    return { sent: sent.length };
  }
}
