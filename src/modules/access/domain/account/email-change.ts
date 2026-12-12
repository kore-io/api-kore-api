/** Trocar o próprio e-mail (Conta RN01 a RN03; decisões 470, 475 e 484). */

/** RN02 (475, A2): o código no endereço novo vale 15 minutos, com 5 tentativas. */
export const EMAIL_CHANGE_CODE_TTL_MS = 15 * 60_000;
export const EMAIL_CHANGE_MAX_ATTEMPTS = 5;
/** RN01 (470(1)): no máximo 1 troca a cada 7 dias feita pela própria pessoa. */
export const OWN_EMAIL_CHANGE_INTERVAL_MS = 7 * 24 * 60 * 60_000;

/** Quando a pessoa pode trocar de novo; nulo se já pode. */
export function nextOwnEmailChangeAt({
  lastChangedAt,
  now,
}: {
  lastChangedAt: Date | null;
  now: Date;
}): Date | null {
  if (!lastChangedAt) return null;
  const availableAt = new Date(lastChangedAt.getTime() + OWN_EMAIL_CHANGE_INTERVAL_MS);
  return availableAt > now ? availableAt : null;
}

/** Até quando o Cancelar da troca vale (475, A1); nulo se usado ou vencido. */
export function cancelableUntil({
  change,
  now,
}: {
  change: { cancelExpiresAt: Date; canceledAt: Date | null } | null;
  now: Date;
}): Date | null {
  if (!change || change.canceledAt || change.cancelExpiresAt <= now) return null;
  return change.cancelExpiresAt;
}

/** A rota do app com o Cancelar; o token vai no fragmento, que não chega a servidor. */
export const EMAIL_CHANGE_CANCEL_PATH = '/cancelar-troca-email';

/** 403: Admin e suporte não trocam o próprio e-mail pelo app (475, A5). */
export class EmailChangeNotAllowedError extends Error {
  override name = 'EmailChangeNotAllowedError';
}

/** 400: o endereço novo é o atual. */
export class SameEmailError extends Error {
  override name = 'SameEmailError';
}

/** 409: a última troca própria foi há menos de 7 dias. */
export class EmailChangeTooSoonError extends Error {
  override name = 'EmailChangeTooSoonError';
  constructor(readonly availableAt: Date) {
    super();
  }
}

/**
 * 422: o código não confere. Não é o 401 do login: aqui há sessão, e o app
 * entenderia que ela venceu.
 */
export class WrongEmailChangeCodeError extends Error {
  override name = 'WrongEmailChangeCodeError';
  constructor(readonly attemptsLeft: number) {
    super();
  }
}

/** O Cancelar que não vale: vencido (ou desconhecido), usado ou sem como desfazer. */
export class EmailChangeCancelError extends Error {
  override name = 'EmailChangeCancelError';
  constructor(readonly reason: 'expired' | 'used' | 'unavailable') {
    super();
  }
}

/** 429: muitos links que não valem, do mesmo IP. */
export class EmailChangeCancelRateLimitedError extends Error {
  override name = 'EmailChangeCancelRateLimitedError';
}

/**
 * 409: o endereço foi de uma conta que ainda pode cancelar a troca (484(1));
 * não cria conta nova. Só sai depois do código certo.
 */
export class EmailReservedError extends Error {
  override name = 'EmailReservedError';
}
