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
