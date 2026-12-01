import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_TIMEZONE } from '@/shared/kernel/time/local-date';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  DECLARED_GIFTS_FILE,
  DECLARED_GIFT_READER,
  type DeclaredGiftReader,
  type DeclaredGiftsFile,
} from '@/modules/gifts/application/ports/declared-gift-reader.port';
import { NoDeclaredGiftsToExportError } from '@/modules/gifts/domain/gifts.errors';

/**
 * GET …/declared-gifts/export (Presentes informados RN09), só das pessoas donas:
 * os ativos (sem desfeitos nem ocultos), também os de presentes encerrados. Sem
 * nenhum, 409 NOTHING_TO_EXPORT. Vale com o casamento bloqueado (é leitura).
 */
@Injectable()
export class ExportDeclaredGifts {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(DECLARED_GIFT_READER) private readonly reader: DeclaredGiftReader,
    @Inject(DECLARED_GIFTS_FILE) private readonly xlsx: DeclaredGiftsFile,
  ) {}

  async execute({
    userId,
    weddingId,
  }: {
    userId: string;
    weddingId: string;
  }): Promise<{ fileName: string; content: Buffer }> {
    await this.authorization.require({ userId, weddingId, action: 'export_declared_gifts' });
    const rows = await this.reader.list({
      weddingId,
      hidden: false,
      giftId: null,
      after: null,
      limit: null,
      details: 'member',
    });
    if (rows.length === 0) throw new NoDeclaredGiftsToExportError();
    const wedding = await this.reader.wedding({ weddingId });
    return {
      // No padrão da Exportação RN09: presentes-ana-e-marcos.xlsx.
      fileName: `presentes-${wedding?.slug ?? 'casamento'}.xlsx`,
      content: await this.xlsx.render({ rows, timezone: wedding?.timezone ?? DEFAULT_TIMEZONE }),
    };
  }
}
