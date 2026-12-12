import { Inject, Injectable } from '@nestjs/common';
import {
  decodeDataSubjectCursor,
  encodeDataSubjectCursor,
  type DataSubjectState,
} from '@/modules/backoffice/domain/data-subject-request';
import {
  DATA_SUBJECT_REQUESTS_READER,
  type DataSubjectRequestRow,
  type DataSubjectRequestsReader,
} from './ports/data-subject-requests.reader.port';

export const DATA_SUBJECT_PAGE_SIZE = 50;

/** O cursor não é um que a API devolveu. */
export class InvalidDataSubjectCursorError extends Error {
  override name = 'InvalidDataSubjectCursorError';
}

/** A fila de pedidos de exclusão do titular (Conta RN19), do mais novo ao mais antigo. */
@Injectable()
export class ListDataSubjectRequests {
  constructor(
    @Inject(DATA_SUBJECT_REQUESTS_READER) private readonly reader: DataSubjectRequestsReader,
  ) {}

  async execute({
    state,
    cursor,
    now,
  }: {
    state: DataSubjectState | null;
    cursor: string | null;
    now: Date;
  }): Promise<{ items: DataSubjectRequestRow[]; nextCursor: string | null }> {
    const decoded = cursor ? decodeDataSubjectCursor({ cursor }) : null;
    if (cursor && !decoded) throw new InvalidDataSubjectCursorError();
    const { rows, next } = await this.reader.list({
      state,
      cursor: decoded,
      limit: DATA_SUBJECT_PAGE_SIZE,
      now,
    });
    return { items: rows, nextCursor: next ? encodeDataSubjectCursor(next) : null };
  }
}
