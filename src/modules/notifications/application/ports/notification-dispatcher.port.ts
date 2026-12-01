/**
 * O aviso, depois do commit da resposta ou do presente informado, de que a
 * notificação nasceu ou somou (Central RN02): o e-mail e o push saem por job (E-mail e push RN01). Uma
 * falha aqui não desfaz a resposta: a rotina de 15 minutos é a rede de segurança.
 */
export interface NotificationDispatcher {
  notified({
    weddingId,
    userIds,
    type,
  }: {
    weddingId: string;
    userIds: readonly string[];
    /** A resposta (padrão) ou o presente informado (Presentes informados RN11). */
    type?: 'rsvp' | 'gift';
  }): Promise<void>;
}

export const NOTIFICATION_DISPATCHER = Symbol('NotificationDispatcher');
