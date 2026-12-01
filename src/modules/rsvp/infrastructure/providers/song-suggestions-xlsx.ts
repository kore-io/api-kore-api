import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { listDateTime } from '@/shared/kernel/time/list-date';
import type {
  SongSuggestionRow,
  SongSuggestionsFile,
} from '@/modules/rsvp/application/ports/song-suggestion-reader.port';

const TITLES = ['Música', 'Quem sugeriu', 'Grupo', 'Data da sugestão'];

/**
 * A lista para o DJ (Música RN06): o Excel com as colunas da página, na mesma
 * ordem, sem juntar repetidas. Toda célula é texto (as regras da exportação da
 * F1): uma música "=SOMA(A1)" sai como texto, sem fórmula.
 */
@Injectable()
export class SongSuggestionsXlsx implements SongSuggestionsFile {
  async render({
    rows,
    timezone,
  }: {
    rows: readonly SongSuggestionRow[];
    timezone: string;
  }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Músicas');
    sheet.addRow(TITLES).font = { bold: true };
    for (const row of rows) {
      const line = sheet.addRow([]);
      [
        row.song,
        row.guestName ?? '',
        row.partyName,
        listDateTime({ at: row.suggestedAt, timezone }),
      ].forEach((value, index) => {
        const cell = line.getCell(index + 1);
        cell.value = value;
        cell.numFmt = '@';
      });
    }
    TITLES.forEach((_, index) => (sheet.getColumn(index + 1).width = 28));
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
