import PDFDocument from 'pdfkit';
import { doorList } from '@/modules/guests/domain/exports/door-list';
import { renderDoorListPdf } from './pdfkit-door-list-renderer';

const HEADING = {
  title: 'Ana & Marcos',
  eventLine: 'Sábado, 14/11/2026 · Campinas (SP)',
  generated: 'Gerado pelo Kore em 13/11/2026',
};
const DISCARD =
  'Esta lista tem dados dos convidados. Depois da festa, apague o arquivo e jogue fora as cópias impressas.';

/** Os textos desenhados, na ordem, e quantas caixas e páginas. */
async function render(guests: Parameters<typeof doorList>[0]['guests']) {
  const text = jest.spyOn(PDFDocument.prototype, 'text');
  const boxes = jest.spyOn(PDFDocument.prototype, 'stroke');
  const pages = jest.spyOn(PDFDocument.prototype, 'addPage');
  try {
    const pdf = await renderDoorListPdf({ list: doorList({ guests }), heading: HEADING });
    return {
      pdf,
      texts: text.mock.calls.map((call) => String(call[0])),
      boxes: boxes.mock.calls.length,
      pages: pages.mock.calls.length,
    };
  } finally {
    jest.restoreAllMocks();
  }
}

const guest = (name: string, table: string | null) => ({
  name,
  partyId: 'p',
  party: 'Família Nunes',
  table,
});

describe('PDF da Lista da portaria (Exportação RN13)', () => {
  it('RN13 - as duas partes, com nome, grupo, mesa e uma caixa "Chegou" por linha', async () => {
    const { pdf, texts, boxes, pages } = await render([
      guest('Sandra', 'Mesa 4'),
      guest('Gabriel', null),
    ]);

    expect(pdf.toString('latin1').startsWith('%PDF')).toBe(true);
    expect(texts.slice(0, 3)).toEqual([
      'Lista da portaria',
      'Ana & Marcos · Sábado, 14/11/2026 · Campinas (SP)',
      'Por nome',
    ]);
    const columns = ['Nome', 'Grupo', 'Mesa', 'Chegou'];
    expect(texts.slice(3, texts.indexOf('Por mesa'))).toEqual([
      ...columns,
      ...['Gabriel', 'Família Nunes', 'Sem mesa'],
      ...['Sandra', 'Família Nunes', 'Mesa 4'],
    ]);
    expect(texts.slice(texts.indexOf('Por mesa') + 1, texts.indexOf(DISCARD))).toEqual([
      ...columns,
      'Mesa 4',
      ...['Sandra', 'Família Nunes', 'Mesa 4'],
      'Sem mesa',
      ...['Gabriel', 'Família Nunes', 'Sem mesa'],
    ]);
    expect(boxes).toBe(4);
    // Cada parte numa página.
    expect(pages).toBe(2);
  });

  it('RN13 e CI RN14 - o aviso de descarte em todas as páginas, com os títulos repetidos', async () => {
    const many = Array.from({ length: 80 }, (_, i) => guest(`Pessoa ${i + 1}`, 'Mesa 1'));

    const { texts, boxes, pages } = await render(many);

    expect(pages).toBeGreaterThan(4);
    expect(texts.filter((value) => value === DISCARD)).toHaveLength(pages);
    expect(texts.filter((value) => value === 'Chegou')).toHaveLength(pages);
    // A mesa que continua repete o título dela.
    const afterByTable = texts.slice(texts.indexOf('Por mesa'));
    expect(afterByTable.filter((value) => value.startsWith('Página '))).toHaveLength(pages);
    expect(boxes).toBe(160);
  });
});
