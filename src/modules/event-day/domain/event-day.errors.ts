export class SeatingTableNotFoundError extends Error {
  override name = 'SeatingTableNotFoundError';
}

export class SeatingTableNameTakenError extends Error {
  override name = 'SeatingTableNameTakenError';
}

export class SeatingTableLimitReachedError extends Error {
  override name = 'SeatingTableLimitReachedError';
}

export class SeatingTableVersionConflictError extends Error {
  override name = 'SeatingTableVersionConflictError';
}

/** Sentar ou mudar de mesa quem recusou (Mapa de mesas RN04). */
export class SeatingGuestDeclinedError extends Error {
  override name = 'SeatingGuestDeclinedError';
}

export class SeatingGuestNotFoundError extends Error {
  override name = 'SeatingGuestNotFoundError';
}

/** O QR inválido, antigo, de outro casamento ou de um grupo na lixeira (Check-in RN06). */
export class CheckInQrInvalidError extends Error {
  constructor() {
    super('O QR não vale.');
    this.name = 'CheckInQrInvalidError';
  }
}

/** Fora da janela, sem data ou com o site fora do ar nada grava (Check-in RN02). */
export class CheckInClosedError extends Error {
  constructor() {
    super('O check-in não está aberto.');
    this.name = 'CheckInClosedError';
  }
}

export class CheckInPartyNotFoundError extends Error {
  constructor() {
    super('Grupo não encontrado.');
    this.name = 'CheckInPartyNotFoundError';
  }
}

export class CheckInRateLimitedError extends Error {
  constructor() {
    super('Leituras demais.');
    this.name = 'CheckInRateLimitedError';
  }
}

export class CheckInCursorInvalidError extends Error {
  constructor() {
    super('O cursor não vale.');
    this.name = 'CheckInCursorInvalidError';
  }
}
