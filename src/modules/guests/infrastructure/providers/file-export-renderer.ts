import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { DoorList } from '@/modules/guests/domain/exports/door-list';
import { renderDoorListPdf } from './pdfkit-door-list-renderer';
import type {
  DoorListHeading,
  ExportRenderer,
  PdfHeading,
} from '@/modules/guests/application/ports/export-reader.port';
import { renderExportPdf } from './pdfkit-export-renderer';
import {
  cellText,
  COLUMN_TITLES,
  type ExportColumn,
  type ExportGuest,
} from '@/modules/guests/domain/exports/export';

/**
 * Os arquivos da exportação (ADR-39): o Excel com o exceljs e o PDF com o
 * pdfkit (pdfkit-export-renderer.ts).
 *
 * O Excel da exportação (RN01 e RN04): uma linha de títulos e uma por
 * convidado, sem resumo. Toda célula é string: um nome "=SOMA(A1:A2)" ou um
 * telefone "+55…" sai como texto, sem fórmula e sem prefixo.
 */
@Injectable()
export class FileExportRenderer implements ExportRenderer {
  pdf({
    guests,
    columns,
    heading,
  }: {
    guests: readonly ExportGuest[];
    columns: readonly ExportColumn[];
    heading: PdfHeading;
  }): Promise<Buffer> {
    return renderExportPdf({ guests, columns, heading });
  }

  doorList({ list, heading }: { list: DoorList; heading: DoorListHeading }): Promise<Buffer> {
    return renderDoorListPdf({ list, heading });
  }

  async xlsx({
    guests,
    columns,
    timezone,
  }: {
    guests: readonly ExportGuest[];
    columns: readonly ExportColumn[];
    timezone: string | null;
  }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Convidados');
    sheet.addRow(columns.map((column) => COLUMN_TITLES[column])).font = { bold: true };
    for (const guest of guests) {
      const row = sheet.addRow([]);
      columns.forEach((column, index) => {
        const cell = row.getCell(index + 1);
        // Atribuição direta de string: o exceljs grava como texto (t="s" ou
        // inlineStr), nunca como fórmula.
        cell.value = cellText({ guest, column, timezone });
        cell.numFmt = '@';
      });
    }
    columns.forEach((_, index) => (sheet.getColumn(index + 1).width = 24));
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
