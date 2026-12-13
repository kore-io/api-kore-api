/** Uma assinatura de push, com a sessão dela. */
export interface StoredPushSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** Sessão revogada (Sair) ou vencida: a assinatura é ignorada e apagada (RN08). */
  sessionActive: boolean;
}

/** O que a notificação `commission` diz (decisão 524(5)). */
export type CommissionNoticeKind = { kind: 'released'; total: number } | { kind: 'payout_minimum' };

/**
 * O tipo do aviso: a resposta, o presente informado (Presentes informados
 * RN11), a cobrança (RN13) ou a comissão disponível (Comissões RN09).
 */
export type PushType = 'rsvp' | 'gift' | 'billing' | 'commission';

/** O que o push precisa, pela conexão do backoffice (o worker). */
export interface PushStore {
  /** Vínculo ativo e a preferência push do tipo (sem linha, desligado). */
  recipient({
    userId,
    weddingId,
    type,
    groupKey,
    now,
  }: {
    userId: string;
    weddingId: string;
    /** O tipo do aviso: a preferência e a notificação são as dele. */
    type: PushType;
    /** O aviso exato; sem ele, o mais novo não lido do tipo. */
    groupKey?: string;
    now: Date;
  }): Promise<{
    member: boolean;
    /** O casamento bloqueado: o push das respostas não sai (Casamento bloqueado RN06). */
    weddingBlocked: boolean;
    /** O dono ou a cerimonialista com Planner, conferido agora (D18); nulo sem vínculo. */
    role: 'owner' | 'planner' | null;
    partnerNames: [string, string];
    /** A preferência push: a do casamento para o dono, a geral para a cerimonialista. */
    push: boolean;
    subscriptions: StoredPushSubscription[];
    /** A notificação não lida do casamento: o que o aviso mostra. */
    notification: {
      groupKey: string;
      count: number;
      firstGroupName: string | null;
      /** Da comissão: em quantas partes ela é, ou o aviso do saldo mínimo (524(5)). */
      commission?: CommissionNoticeKind;
    } | null;
  }>;
  remove({ ids }: { ids: readonly string[] }): Promise<void>;
  markSuccess({ ids, now }: { ids: readonly string[]; now: Date }): Promise<void>;
}

export const PUSH_STORE = Symbol('PushStore');
