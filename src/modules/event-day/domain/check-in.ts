import { eventWindow, type EventWindow } from '@/modules/access/domain/event-staff/event-staff';

/** Pessoas num "Marcar todos os confirmados" (Check-in, Contrato). */
export const CHECK_IN_BATCH_MAX = 200;
/** A busca por nome: a partir de 2 letras, até 20 pessoas (RN08). */
export const CHECK_IN_SEARCH_MIN = 2;
export const CHECK_IN_SEARCH_LIMIT = 20;

/** As listas do placar (RN10), de 50 em 50. */
export const CHECK_IN_LIST_KINDS = ['arrived', 'missing'] as const;
export type CheckInListKind = (typeof CHECK_IN_LIST_KINDS)[number];
export const CHECK_IN_LIST_PAGE = 50;

/** Por onde a pessoa foi achada, para o log (RN15). */
export const CHECK_IN_SOURCES = ['qr', 'search'] as const;
export type CheckInSource = (typeof CHECK_IN_SOURCES)[number];

export const CHECK_IN_SKIP_REASONS = ['already_checked_in', 'not_found'] as const;
export type CheckInSkipReason = (typeof CHECK_IN_SKIP_REASONS)[number];

export const CHECK_IN_MODES = ['live', 'test', 'read_only'] as const;
export type CheckInMode = (typeof CHECK_IN_MODES)[number];

export const CHECK_IN_REASONS = [
  'before_window',
  'after_window',
  'draft',
  'expired',
  'no_date',
  'blocked',
  'deletion_scheduled',
  'support',
] as const;
export type CheckInReason = (typeof CHECK_IN_REASONS)[number];

export interface CheckInWedding {
  status: string;
  eventDate: Date | null;
  timezone: string | null;
  blocked: boolean;
  deletionScheduled: boolean;
}

export interface CheckInState {
  /** Só o `live` grava chegada. */
  mode: CheckInMode;
  /** Por que não é `live`; nulo no `live`. */
  reason: CheckInReason | null;
  window: EventWindow | null;
}

const ON_AIR = new Set(['published', 'post_event', 'grace']);

/**
 * O que o Check-in faz agora (RN02, RN03 e RN12). Quem não pode escrever de
 * jeito nenhum (Ver como o casal, bloqueio, exclusão agendada) só lê; fora da
 * janela, sem data ou com o site fora do ar, é o modo de teste. O "site no ar"
 * é o `live` da `wedding_site_state`, sem o bloqueio e a exclusão, já vistos.
 */
export function checkInState({
  wedding,
  support,
  now,
}: {
  wedding: CheckInWedding;
  support: boolean;
  now: Date;
}): CheckInState {
  const window = eventWindow(wedding);
  const state = (mode: CheckInMode, reason: CheckInReason | null) => ({ mode, reason, window });
  if (support) return state('read_only', 'support');
  if (wedding.blocked) return state('read_only', 'blocked');
  if (wedding.deletionScheduled) return state('read_only', 'deletion_scheduled');
  if (!window) return state('test', 'no_date');
  if (now < window.start) return state('test', 'before_window');
  if (now >= window.end) return state('test', 'after_window');
  if (ON_AIR.has(wedding.status)) return state('live', null);
  return state('test', wedding.status === 'expired' ? 'expired' : 'draft');
}

/** O termo da busca vira um LIKE; os curingas digitados valem como texto. */
export function searchPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}

/**
 * Onde a página parou. Quem chegou vem do mais recente; quem falta, pelo grupo
 * e pela ordem dentro dele.
 */
export type CheckInListKey =
  | { kind: 'arrived'; checkedInAt: Date; guestId: string }
  | { kind: 'missing'; partyKey: string; partyId: string; joinedAt: Date; guestId: string };

export function encodeListCursor(key: CheckInListKey): string {
  const parts =
    key.kind === 'arrived'
      ? [key.kind, key.checkedInAt.toISOString(), key.guestId]
      : [key.kind, key.partyKey, key.partyId, key.joinedAt.toISOString(), key.guestId];
  return Buffer.from(JSON.stringify(parts)).toString('base64url');
}

/** O `toISOString` de um ano de 1 a 9999. */
const CURSOR_DATE = /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Nulo se o cursor não é um destes ou é da outra lista. */
export function decodeListCursor({
  cursor,
  kind,
}: {
  cursor: string;
  kind: CheckInListKind;
}): CheckInListKey | null {
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(cursor, 'base64url').toString());
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || !parts.every((part) => typeof part === 'string')) return null;
  const [read, ...rest] = parts;
  if (read !== kind) return null;
  // Só a data como o cursor a grava: o Date aceita anos que o Postgres recusa.
  const date = (value: string) =>
    CURSOR_DATE.test(value) && !Number.isNaN(Date.parse(value)) ? new Date(value) : null;
  if (kind === 'arrived') {
    const [at = '', guestId = ''] = rest;
    const checkedInAt = date(at);
    return rest.length === 2 && checkedInAt && UUID.test(guestId)
      ? { kind, checkedInAt, guestId }
      : null;
  }
  const [partyKey = '', partyId = '', at = '', guestId = ''] = rest;
  const joinedAt = date(at);
  // O NUL não cabe num texto do Postgres.
  return rest.length === 4 &&
    joinedAt &&
    UUID.test(partyId) &&
    UUID.test(guestId) &&
    !partyKey.includes('\u0000')
    ? { kind, partyKey, partyId, joinedAt, guestId }
    : null;
}
