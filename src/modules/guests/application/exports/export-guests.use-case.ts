import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  PRODUCT_EVENT_RECORDER,
  type ProductEventRecorder,
} from '@/modules/product-events/application/ports/product-event-recorder.port';
import { AFTER_COMMIT, type AfterCommit } from '@/shared/database/after-commit.port';
import {
  eventLine,
  exportFileName,
  filterLabel,
  generatedLine,
  summaryLine,
  orderedColumns,
  XLSX_ONLY_COLUMNS,
  type ExportColumn,
  type ExportFormat,
  type ExportWho,
} from '@/modules/guests/domain/exports/export';
import { doorList } from '@/modules/guests/domain/exports/door-list';
import { WeddingNotFoundError } from '@/modules/access/domain/access.errors';
import {
  GuestFieldsInvalidError,
  NothingToExportError,
} from '@/modules/guests/domain/guests.errors';
import {
  EXPORT_READER,
  EXPORT_RENDERER,
  type ExportReader,
  type ExportRenderer,
  type ExportWedding,
} from '@/modules/guests/application/ports/export-reader.port';

export interface ExportedFile {
  fileName: string;
  contentType: string;
  content: Buffer;
}

const CONTENT_TYPES: Record<ExportFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  door_list: 'application/pdf',
};

/**
 * Exportar (Exportação RN01 a RN09): o arquivo na hora, com o filtro e as
 * colunas escolhidos. É leitura: qualquer vínculo (export_guests) e vale no
 * casamento bloqueado (RN07). Grava guests.exported no log, sem a lista nem
 * dado pessoal (RN08), e, com a coluna Restrição alimentar, o evento
 * exportacao_buffet depois do commit. A Lista da portaria (RN13) tem regra
 * própria de quem entra, sem filtro nem colunas, com o mesmo log.
 */
@Injectable()
export class ExportGuests {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(EXPORT_READER) private readonly reader: ExportReader,
    @Inject(EXPORT_RENDERER) private readonly renderer: ExportRenderer,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
    @Inject(PRODUCT_EVENT_RECORDER) private readonly productEvents: ProductEventRecorder,
    @Inject(AFTER_COMMIT) private readonly afterCommit: AfterCommit,
  ) {}

  async execute({
    userId,
    weddingId,
    format,
    who,
    tagId,
    columns: requested,
    ip,
    now,
  }: {
    userId: string;
    weddingId: string;
    format: ExportFormat;
    /** Sem valor na Lista da portaria. */
    who?: ExportWho;
    tagId?: string;
    columns?: readonly ExportColumn[];
    ip: string | null;
    now: Date;
  }): Promise<ExportedFile> {
    const role = await this.authorization.require({ userId, weddingId, action: 'export_guests' });
    if (format === 'door_list') return this.doorListFile({ userId, weddingId, ip, now });
    // O DTO exige os dois nos outros formatos.
    if (!who || !requested) throw new Error('Exportação sem filtro ou sem colunas');
    const columns = orderedColumns({ columns: requested }).filter(
      (column) => format === 'xlsx' || !XLSX_ONLY_COLUMNS.includes(column),
    );
    if (columns.length === 0)
      throw new GuestFieldsInvalidError({
        issues: [{ path: 'columns', code: 'IS_NOT_EMPTY', params: {} }],
      });
    // A tag só vale com who=tag (sugestão do Crivo na 67-exportacao).
    const filterTagId = who === 'tag' ? tagId : undefined;
    const tagName =
      who === 'tag' && tagId ? await this.reader.activeTagName({ weddingId, tagId }) : null;
    if (who === 'tag' && !tagName)
      throw new GuestFieldsInvalidError({
        issues: [{ path: 'tag', code: tagId ? 'TAG_NOT_FOUND' : 'IS_NOT_EMPTY', params: {} }],
      });
    const wedding = await this.weddingOf({ weddingId });

    const guests = await this.reader.guests({ weddingId, who, tagId: filterTagId });
    if (guests.length === 0) throw new NothingToExportError();
    const content =
      format === 'pdf'
        ? await this.renderer.pdf({
            guests,
            columns,
            heading: {
              title: wedding.coupleNames,
              eventLine: eventLine(wedding),
              filter: filterLabel({ who, tagName: tagName ?? undefined }),
              summary: summaryLine({ guests }),
              generated: generatedLine({ now, timezone: wedding.timezone }),
            },
          })
        : await this.renderer.xlsx({ guests, columns, timezone: wedding.timezone });

    // O filtro por tag vai pelo id (186(6)); nada da lista.
    await this.record({
      userId,
      weddingId,
      ip,
      data: {
        format,
        who,
        ...(filterTagId ? { tagId: filterTagId } : {}),
        columns,
        guests: guests.length,
      },
    });
    if (columns.includes('dietaryRestriction'))
      this.afterCommit.schedule(() =>
        this.productEvents.record({
          event: {
            name: 'exportacao_buffet',
            weddingId,
            props: { formato: format, quem: role, filtro: who },
          },
          occurredAt: now,
        }),
      );

    return {
      fileName: exportFileName({ slug: wedding.slug, timezone: wedding.timezone, now, format }),
      contentType: CONTENT_TYPES[format],
      content,
    };
  }

  private async doorListFile({
    userId,
    weddingId,
    ip,
    now,
  }: {
    userId: string;
    weddingId: string;
    ip: string | null;
    now: Date;
  }): Promise<ExportedFile> {
    const wedding = await this.weddingOf({ weddingId });
    const guests = await this.reader.doorListGuests({ weddingId });
    if (guests.length === 0) throw new NothingToExportError();
    const content = await this.renderer.doorList({
      list: doorList({ guests }),
      heading: {
        title: wedding.coupleNames,
        eventLine: eventLine(wedding),
        generated: generatedLine({ now, timezone: wedding.timezone }),
      },
    });
    await this.record({
      userId,
      weddingId,
      ip,
      data: { format: 'door_list', guests: guests.length },
    });
    return {
      fileName: exportFileName({
        slug: wedding.slug,
        timezone: wedding.timezone,
        now,
        format: 'door_list',
      }),
      contentType: CONTENT_TYPES.door_list,
      content,
    };
  }

  private async weddingOf({ weddingId }: { weddingId: string }): Promise<ExportWedding> {
    const wedding = await this.reader.wedding({ weddingId });
    // Sem endereço só a lápide do expurgo, que não tem lista.
    if (!wedding) throw new WeddingNotFoundError();
    return wedding;
  }

  /** guests.exported (RN08): quem e o quê, sem a lista nem dado pessoal. */
  private record({
    userId,
    weddingId,
    ip,
    data,
  }: {
    userId: string;
    weddingId: string;
    ip: string | null;
    data: Record<string, string | number | string[]>;
  }): Promise<void> {
    return this.log.record({
      entry: {
        action: 'guests.exported',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data,
        ...(ip ? { ip } : {}),
      },
    });
  }
}
