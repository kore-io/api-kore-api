export class EventStaffNotFoundError extends Error {
  override name = 'EventStaffNotFoundError';
}

/** Convite ou acesso ativo para o mesmo e-mail (RN03). */
export class EventStaffAlreadyInvitedError extends Error {
  override name = 'EventStaffAlreadyInvitedError';
}

export class EventStaffLimitReachedError extends Error {
  override name = 'EventStaffLimitReachedError';
}

/** Os 20 convites do dia de quem convida (RN03). */
export class EventStaffInviteRateLimitedError extends Error {
  override name = 'EventStaffInviteRateLimitedError';
}

export class EventStaffWindowEndedError extends Error {
  override name = 'EventStaffWindowEndedError';
}

/** O aceite com outro e-mail (RN04); leva o convidado já mascarado (decisão 459(5)). */
export class EventStaffEmailMismatchError extends Error {
  override name = 'EventStaffEmailMismatchError';

  constructor(readonly emailMasked: string) {
    super('The invitation was sent to another e-mail.');
  }
}

/** Muitas aberturas de link inválido do mesmo IP. */
export class EventStaffInvitationRateLimitedError extends Error {
  override name = 'EventStaffInvitationRateLimitedError';
}

/** O que falta no aceite: o nome ou a marcação dos textos (400). */
export class EventStaffAcceptanceMissingError extends Error {
  override name = 'EventStaffAcceptanceMissingError';

  constructor(readonly fields: readonly string[]) {
    super(`Missing: ${fields.join(', ')}.`);
  }
}
