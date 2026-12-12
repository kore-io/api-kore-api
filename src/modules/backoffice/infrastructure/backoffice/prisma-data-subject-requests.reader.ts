import { Injectable } from '@nestjs/common';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import type {
  DataSubjectRequestRow,
  DataSubjectRequestsReader,
} from '@/modules/backoffice/application/ports/data-subject-requests.reader.port';
import {
  type DataSubjectState,
  dataSubjectState,
} from '@/modules/backoffice/domain/data-subject-request';

const day = (value: Date | null): string | null => value?.toISOString().slice(0, 10) ?? null;

const STATUS_OF: Record<DataSubjectState, string> = {
  cooling_off: 'scheduled',
  waiting_hold: 'waiting_lock',
  completed: 'completed',
};

interface Row {
  id: string;
  user_id: string;
  name: string | null;
  email: string | null;
  origin: 'self' | 'admin';
  requested_at: Date;
  received_at: Date | null;
  response_due_on: Date | null;
  answered_at: Date | null;
  status: string;
  access_ends_on: Date;
}

/** Pela conexão do backoffice; o cancelado fica fora da fila. */
@Injectable()
export class PrismaDataSubjectRequestsReader implements DataSubjectRequestsReader {
  constructor(private readonly db: BackofficePrismaService) {}

  async list({
    state,
    cursor,
    limit,
    now,
  }: Parameters<DataSubjectRequestsReader['list']>[0]): Promise<
    Awaited<ReturnType<DataSubjectRequestsReader['list']>>
  > {
    const status = state ? STATUS_OF[state] : null;
    const page = await this.db.$queryRaw<Row[]>`
      SELECT r.id::text AS id, r.user_id::text AS user_id, u.name, u.email::text AS email,
             r.origin::text AS origin, r.requested_at, r.received_at, r.response_due_on,
             r.answered_at, r.status::text AS status, r.access_ends_on
      FROM account_deletion_requests r
      JOIN users u ON u.id = r.user_id
      WHERE r.status <> 'canceled'
        AND (${status}::text IS NULL OR r.status::text = ${status}::text)
        AND (${cursor?.requestedAt ?? null}::timestamptz IS NULL
             OR (r.requested_at, r.id) < (${cursor?.requestedAt ?? null}::timestamptz,
                                          ${cursor?.id ?? null}::uuid))
      ORDER BY r.requested_at DESC, r.id DESC
      LIMIT ${limit + 1}`;
    const more = page.length > limit;
    const rows: DataSubjectRequestRow[] = [];
    for (const row of page.slice(0, limit)) {
      const rowState = dataSubjectState({ status: row.status });
      if (!rowState) continue;
      const holds =
        rowState === 'completed'
          ? []
          : await this.db.$queryRaw<{ kind: string; until: Date | null }[]>`
              SELECT kind, until FROM account_deletion_request_holds(
                ${row.id}::uuid, ${now}::timestamptz)
              ORDER BY until NULLS LAST, kind`;
      rows.push({
        id: row.id,
        userId: row.user_id,
        name: row.name,
        email: row.email,
        origin: row.origin,
        requestedAt: row.requested_at,
        receivedAt: day(row.received_at),
        respondBy: day(row.response_due_on),
        answeredAt: row.answered_at,
        state: rowState,
        accessEndsOn: day(row.access_ends_on)!,
        holds: holds.map((hold) => ({ kind: hold.kind, until: hold.until })),
      });
    }
    const last = page[limit - 1];
    return {
      rows,
      next: more && last ? { requestedAt: last.requested_at, id: last.id } : null,
    };
  }
}
