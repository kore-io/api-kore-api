import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import type { DoorListHeading } from '@/modules/guests/application/ports/export-reader.port';
import { DOOR_LIST_TEXTS, type DoorList, type DoorListRow } from '../../domain/exports/door-list';

const FONTS_DIR = join(__dirname, '..', 'fonts');
const FONT = {
  display: join(FONTS_DIR, 'CormorantGaramond-SemiBold.ttf'),
  regular: join(FONTS_DIR, 'NunitoSans-Regular.ttf'),
  semibold: join(FONTS_DIR, 'NunitoSans-SemiBold.ttf'),
  bold: join(FONTS_DIR, 'NunitoSans-Bold.ttf'),
};
const COLOR = { ink: '#241a1e', gray700: '#5c5055', divider: '#e3d9db', band: '#f4efef' };

/** A4 em pontos. */
const LAYOUT = {
  left: 30,
  width: 535,
  top: 36,
  /** Abaixo daqui é o rodapé: o aviso de descarte, a data e a página. */
  bottom: 770,
  footer: 782,
  row: 20,
  band: 20,
  box: 11,
};
/** Nome, grupo, mesa e a caixa "Chegou". */
const COLUMNS = [200, 165, 120, 50];

/**
 * O PDF da Lista da portaria (Exportação RN13): "Por nome" e, em página nova,
 * "Por mesa". Em toda página os títulos das colunas, para marcar à caneta, e o
 * aviso de descarte, porque as folhas se separam na porta.
 */
export function renderDoorListPdf({
  list,
  heading,
}: {
  list: DoorList;
  heading: DoorListHeading;
}): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    bufferPages: true,
    info: { Title: `${DOOR_LIST_TEXTS.title} · ${heading.title}`, Creator: 'Kore' },
  });
  for (const [name, path] of Object.entries(FONT)) doc.registerFont(name, path);

  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const text = (
    value: string,
    {
      x = LAYOUT.left,
      y,
      width = LAYOUT.width,
      font = 'regular',
      size = 10,
      color = COLOR.ink,
    }: {
      x?: number;
      y: number;
      width?: number;
      font?: keyof typeof FONT;
      size?: number;
      color?: string;
    },
  ) =>
    doc
      .font(font)
      .fontSize(size)
      .fillColor(color)
      .text(value, x, y, { width, lineBreak: false, ellipsis: true, height: size * 1.3 });
  const xs = COLUMNS.map(
    (_, index) => LAYOUT.left + COLUMNS.slice(0, index).reduce((sum, width) => sum + width, 0),
  );
  const rule = (y: number) => doc.rect(LAYOUT.left, y, LAYOUT.width, 0.75).fill(COLOR.divider);

  let y = LAYOUT.top;
  text(DOOR_LIST_TEXTS.title, { y, font: 'display', size: 22 });
  y += 30;
  text([heading.title, heading.eventLine].filter(Boolean).join(' · '), {
    y,
    color: COLOR.gray700,
  });
  y += 24;

  const columnTitles = () => {
    DOOR_LIST_TEXTS.columns.forEach((title, index) =>
      text(title, {
        x: xs[index],
        y,
        width: COLUMNS[index] - 6,
        font: 'bold',
        size: 9,
        color: COLOR.gray700,
      }),
    );
    rule(y + 14);
    y += 18;
  };
  const newPage = () => {
    doc.addPage({ size: 'A4', margin: 0 });
    y = LAYOUT.top;
  };
  const partTitle = (title: string) => {
    text(title, { y, font: 'semibold', size: 13 });
    y += 22;
    columnTitles();
  };
  const row = ({ name, party, table }: DoorListRow) => {
    [name, party, table].forEach((value, index) =>
      text(value, { x: xs[index], y: y + 4, width: COLUMNS[index] - 6 }),
    );
    doc
      .rect(xs[3] + 10, y + 3, LAYOUT.box, LAYOUT.box)
      .lineWidth(0.75)
      .stroke(COLOR.ink);
    rule(y + LAYOUT.row - 1);
    y += LAYOUT.row;
  };

  partTitle(DOOR_LIST_TEXTS.byName);
  for (const item of list.byName) {
    if (y + LAYOUT.row > LAYOUT.bottom) {
      newPage();
      columnTitles();
    }
    row(item);
  }

  newPage();
  partTitle(DOOR_LIST_TEXTS.byTable);
  for (const section of list.byTable) {
    const band = () => {
      doc.rect(LAYOUT.left, y, LAYOUT.width, LAYOUT.band - 2).fill(COLOR.band);
      text(section.title, { x: LAYOUT.left + 6, y: y + 3, font: 'semibold' });
      y += LAYOUT.band;
    };
    // O título da mesa não fica sozinho no pé da página.
    if (y + LAYOUT.band + LAYOUT.row > LAYOUT.bottom) {
      newPage();
      columnTitles();
    }
    band();
    for (const item of section.rows) {
      if (y + LAYOUT.row > LAYOUT.bottom) {
        newPage();
        columnTitles();
        band();
      }
      row(item);
    }
  }

  const { start, count } = doc.bufferedPageRange();
  for (let page = start; page < start + count; page++) {
    doc.switchToPage(page);
    rule(LAYOUT.footer);
    text(DOOR_LIST_TEXTS.discard, { y: LAYOUT.footer + 8, font: 'semibold', size: 9 });
    text(heading.generated, { y: LAYOUT.footer + 24, size: 9, color: COLOR.gray700 });
    const label = `Página ${page - start + 1} de ${count}`;
    doc.font('regular').fontSize(9);
    const labelWidth = Math.ceil(doc.widthOfString(label)) + 1;
    text(label, {
      x: LAYOUT.left + LAYOUT.width - labelWidth,
      y: LAYOUT.footer + 24,
      width: labelWidth,
      size: 9,
      color: COLOR.gray700,
    });
  }
  doc.end();
  return done;
}
