import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { listDateTime } from '@/shared/kernel/time/list-date';
import type { DeclaredGiftsFile } from '@/modules/gifts/application/ports/declared-gift-reader.port';

const TITLES = ['Grupo', 'Quem assinou', 'Presente', 'Valor informado', 'Mensagem', 'Data'];

/** O que some com o expurgo (Presentes informados RN13; decisão 383). */
export const REMOVED_PARTY = 'Grupo removido';
export const REMOVED_PERSON = 'Pessoa removida';

/** "R$ 500" ou "R$ 1.500,50": os centavos só quando houver (Voz). */
export function amountInReais({ amountCents }: { amountCents: number }): string {
  const digits = amountCents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amountCents / 100);
}

/**
 * A planilha dos informados (RN09): as colunas da tela, do mais novo para o mais
 * antigo. Toda célula é texto, sem prefixo (as regras da Exportação de
 * convidados): uma mensagem "=1+1" sai como foi digitada.
 */
@Injectable()
export class DeclaredGiftsXlsx implements DeclaredGiftsFile {
  async render({ rows, timezone }: Parameters<DeclaredGiftsFile['render']>[0]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Presentes informados');
    sheet.addRow(TITLES).font = { bold: true };
    for (const row of rows) {
      const { signerName, amountCents, message } = row.details!;
      const line = sheet.addRow([]);
      [
        row.partyName ?? REMOVED_PARTY,
        signerName ?? REMOVED_PERSON,
        row.giftTitle,
        amountInReais({ amountCents }),
        message ?? '',
        listDateTime({ at: row.createdAt, timezone }),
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
