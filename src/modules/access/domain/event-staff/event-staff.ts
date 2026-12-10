import { zonedInstant } from '@/shared/kernel/time/zoned-instant';

/** Equipe do evento (RN03 a RN05; decisões 406 e 407). */
export const EVENT_STAFF_MAX = 10;
export const EVENT_STAFF_INVITES_PER_DAY = 20;
export const EVENT_STAFF_INVITE_DAYS = 30;

const DAY_MS = 24 * 60 * 60_000;

export interface EventWindow {
  start: Date;
  end: Date;
}

/**
 * A janela (RN05): da véspera às 00:00 ao dia seguinte às 12:00, no fuso do
 * casamento. Sem data não há janela. É a mesma conta da event_staff_wedding_ids().
 */
export function eventWindow({
  eventDate,
  timezone,
}: {
  eventDate: Date | null;
  timezone: string | null;
}): EventWindow | null {
  if (!eventDate) return null;
  const day = (offset: number) =>
    new Date(eventDate.getTime() + offset * DAY_MS).toISOString().slice(0, 10);
  return {
    start: zonedInstant({ date: day(-1), hour: 0, timezone }),
    end: zonedInstant({ date: day(1), hour: 12, timezone }),
  };
}

export function windowEnded({ window, now }: { window: EventWindow | null; now: Date }): boolean {
  return window !== null && now >= window.end;
}

/** O teto de 30 dias, guardado no convite (RN04). */
export function inviteDeadline({ now }: { now: Date }): Date {
  return new Date(now.getTime() + EVENT_STAFF_INVITE_DAYS * DAY_MS);
}

/**
 * Até quando o convite vale: o fim da janela ou os 30 dias, o que vier antes
 * (RN04). Pela data atual do casamento: mudar a data muda a conta.
 */
export function inviteExpiresAt({
  expiresAt,
  window,
}: {
  expiresAt: Date;
  window: EventWindow | null;
}): Date {
  return window && window.end < expiresAt ? window.end : expiresAt;
}

export type EventStaffSituation = 'pending' | 'expired' | 'accepted';

export function eventStaffSituation({
  status,
  expiresAt,
  window,
  now,
}: {
  status: 'pending' | 'accepted';
  expiresAt: Date;
  window: EventWindow | null;
  now: Date;
}): EventStaffSituation {
  if (status === 'accepted') return 'accepted';
  return inviteExpiresAt({ expiresAt, window }) > now ? 'pending' : 'expired';
}

/**
 * Quem conta nos 10 (decisão 407(4)): o aceito cuja janela não acabou e o
 * convite pendente não vencido. Os removidos e os que caíram nem chegam aqui.
 */
export function countsTowardsLimit({
  situation,
  window,
  now,
}: {
  situation: EventStaffSituation;
  window: EventWindow | null;
  now: Date;
}): boolean {
  if (situation === 'accepted') return !windowEnded({ window, now });
  return situation === 'pending';
}

/** O e-mail convidado para quem entrou com outra conta (decisão 410(6)): m***@gmail.com. */
export function maskInvitedEmail({ email }: { email: string }): string {
  const at = email.lastIndexOf('@');
  return `${[...email.slice(0, at)][0] ?? ''}***${email.slice(at)}`;
}

/** Como o acesso aceito aparece para a própria pessoa no GET /v1/me. */
export type EventStaffState = 'upcoming' | 'open' | 'suspended';

/**
 * O estado do acesso aceito e não revogado (decisão 407(2)): nulo quando a
 * janela acabou. Sem data não há janela: o acesso fica por vir.
 */
export function eventStaffState({
  window,
  suspended,
  now,
}: {
  window: EventWindow | null;
  suspended: boolean;
  now: Date;
}): EventStaffState | null {
  if (windowEnded({ window, now })) return null;
  if (suspended) return 'suspended';
  return window && window.start <= now ? 'open' : 'upcoming';
}

/**
 * A sessão de quem é só equipe cai quando não sobra acesso por vir, aberto ou
 * suspenso (RN05; decisão 417(1)), e só se o login foi antes de o último acabar,
 * por remoção ou pelo fim da janela: o login feito depois vale como o de uma
 * conta sem perfil (decisão 461).
 */
export function staffOnlySessionEnded({
  accesses,
  authenticatedAt,
  now,
}: {
  accesses: readonly { window: EventWindow | null; revokedAt: Date | null }[];
  authenticatedAt: Date;
  now: Date;
}): boolean {
  const ends = accesses.map(({ window, revokedAt }) => {
    const byWindow = window && window.end <= now ? window.end : null;
    if (!revokedAt) return byWindow;
    return byWindow && byWindow < revokedAt ? byWindow : revokedAt;
  });
  if (ends.some((end) => end === null)) return false;
  return ends.some((end) => end !== null && end > authenticatedAt);
}
