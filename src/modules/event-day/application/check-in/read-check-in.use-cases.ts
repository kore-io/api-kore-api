import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  CHECK_IN_STORE,
  type CheckInPartyRow,
  type CheckInScore,
  type CheckInSearchRow,
  type CheckInStore,
} from '@/modules/event-day/application/ports/check-in-store.port';
import {
  SEATING_STORE,
  type SeatingStore,
} from '@/modules/event-day/application/ports/seating-store.port';
import {
  CHECK_IN_LIST_PAGE,
  CHECK_IN_SEARCH_LIMIT,
  checkInState,
  decodeListCursor,
  encodeListCursor,
  searchPattern,
  type CheckInListKind,
  type CheckInState,
} from '@/modules/event-day/domain/check-in';
import {
  CheckInCursorInvalidError,
  CheckInPartyNotFoundError,
  CheckInQrInvalidError,
  CheckInRateLimitedError,
} from '@/modules/event-day/domain/event-day.errors';
import { compareNames } from '@/modules/event-day/domain/seating';
import { SupportContext } from '@/shared/database/support-context';
import { IpFailureLimit } from '@/shared/rate-limit/ip-failure-limit';
import {
  CHECK_IN_QR_FAILURES_PER_MINUTE,
  CHECK_IN_QR_THROTTLER,
} from '@/shared/rate-limit/rate-limits';

interface Reader {
  userId: string;
  weddingId: string;
}

export interface CheckInParty {
  partyId: string;
  partyName: string;
  guests: (Omit<CheckInPartyRow['guests'][number], 'checkedInByUserId'> & {
    /** Com a chegada e sem nome: a conta de quem marcou foi excluída (RN17). */
    checkedInBy: { name: string | null } | null;
  })[];
}

/** O grupo como o Check-in o mostra, aberto pelo QR, pela busca ou pelas listas. */
@Injectable()
export class CheckInParties {
  constructor(@Inject(CHECK_IN_STORE) private readonly store: CheckInStore) {}

  async load({
    weddingId,
    partyId,
  }: {
    weddingId: string;
    partyId: string;
  }): Promise<CheckInParty | null> {
    const party = await this.store.party({ weddingId, partyId });
    if (!party) return null;
    const names = await this.store.checkedInNames({ weddingId });
    return {
      ...party,
      guests: party.guests.map(({ checkedInByUserId, ...guest }) => ({
        ...guest,
        checkedInBy: guest.checkedInAt
          ? { name: (checkedInByUserId ? names.get(checkedInByUserId) : null) ?? null }
          : null,
      })),
    };
  }
}

/** Resolve o QR do convite (RN06). Não grava nada. */
@Injectable()
export class LookupCheckInQr {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(CHECK_IN_STORE) private readonly store: CheckInStore,
    private readonly parties: CheckInParties,
    private readonly support: SupportContext,
    private readonly failures: IpFailureLimit,
  ) {}

  async execute({
    userId,
    weddingId,
    token,
    ip,
    now,
  }: Reader & { token: string; ip: string; now: Date }): Promise<
    CheckInParty & Pick<CheckInState, 'mode' | 'reason'>
  > {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'view_event_day' });
    const limit = { throttler: CHECK_IN_QR_THROTTLER, ip };
    if (await this.failures.isBlocked({ ...limit, limit: CHECK_IN_QR_FAILURES_PER_MINUTE }))
      throw new CheckInRateLimitedError();
    const partyId = await this.store.partyByToken({ weddingId, token });
    const party = partyId ? await this.parties.load({ weddingId, partyId }) : null;
    if (!party) {
      // Conta só o QR que não vale; o convite bom não gasta o limite do IP.
      await this.failures.recordFailure(limit);
      throw new CheckInQrInvalidError();
    }
    const { mode, reason } = checkInState({
      wedding: await this.store.wedding({ weddingId }),
      support: this.support.forWedding(weddingId) !== undefined,
      now,
    });
    return { ...party, mode, reason };
  }
}

/** O grupo aberto pela busca ou pelas listas. */
@Injectable()
export class GetCheckInParty {
  constructor(
    private readonly authorization: WeddingAuthorization,
    private readonly parties: CheckInParties,
  ) {}

  async execute({
    userId,
    weddingId,
    partyId,
  }: Reader & { partyId: string }): Promise<CheckInParty> {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'view_event_day' });
    const party = await this.parties.load({ weddingId, partyId });
    if (!party) throw new CheckInPartyNotFoundError();
    return party;
  }
}

/** A busca por nome de convidado ou de grupo, sem diferenciar acento (RN08). */
@Injectable()
export class SearchCheckIn {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(CHECK_IN_STORE) private readonly store: CheckInStore,
  ) {}

  async execute({
    userId,
    weddingId,
    term,
  }: Reader & { term: string }): Promise<CheckInSearchRow[]> {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'view_event_day' });
    return this.store.search({
      weddingId,
      pattern: searchPattern(term),
      limit: CHECK_IN_SEARCH_LIMIT,
    });
  }
}

/** As mesas para o "Mudar de mesa" (RN11), com os lugares ocupados. */
@Injectable()
export class ListCheckInTables {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SEATING_STORE) private readonly seating: SeatingStore,
  ) {}

  async execute({ userId, weddingId }: Reader) {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'view_event_day' });
    const occupancy = await this.seating.occupancy({ weddingId });
    return (await this.seating.tables({ weddingId }))
      .map(({ id, name, seats }) => ({ id, name, seats, occupied: occupancy.get(id) ?? 0 }))
      .sort((a, b) => compareNames(a.name, b.name));
  }
}

export interface CheckInBoard extends CheckInState, CheckInScore {
  slug: string | null;
}

/** O estado e o placar, que o app consulta de tempos em tempos (RN10). */
@Injectable()
export class GetCheckInBoard {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(CHECK_IN_STORE) private readonly store: CheckInStore,
    private readonly support: SupportContext,
  ) {}

  async execute({ userId, weddingId, now }: Reader & { now: Date }): Promise<CheckInBoard> {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'view_event_day' });
    const { slug, ...wedding } = await this.store.wedding({ weddingId });
    const state = checkInState({
      wedding,
      support: this.support.forWedding(weddingId) !== undefined,
      now,
    });
    return { slug, ...state, ...(await this.store.score({ weddingId })) };
  }
}

/** "Chegaram" e "faltam", com cursor (RN10). */
@Injectable()
export class ListCheckInGuests {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(CHECK_IN_STORE) private readonly store: CheckInStore,
  ) {}

  async execute({
    userId,
    weddingId,
    kind,
    cursor,
  }: Reader & { kind: CheckInListKind; cursor?: string }): Promise<{
    rows: CheckInSearchRow[];
    nextCursor: string | null;
  }> {
    await this.authorization.requireEventDay({ userId, weddingId, action: 'view_event_day' });
    const after = cursor === undefined ? null : decodeListCursor({ cursor, kind });
    if (cursor !== undefined && !after) throw new CheckInCursorInvalidError();
    const found = await this.store.list({
      weddingId,
      kind,
      after,
      limit: CHECK_IN_LIST_PAGE + 1,
    });
    const page = found.slice(0, CHECK_IN_LIST_PAGE);
    const last = page.at(-1);
    return {
      rows: page.map(({ person }) => person),
      nextCursor: found.length > page.length && last ? encodeListCursor(last.key) : null,
    };
  }
}
