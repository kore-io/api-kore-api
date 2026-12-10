import { WeddingPseudonymizer } from '@/modules/product-events/infrastructure/providers/wedding-pseudonymizer';
import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';
const DEFAULT_COLUMNS = 'name,party,ageGroup,dietaryRestriction,rsvp';

/** Exportação de convidados em Excel (banco real). */
describe('Exportação de convidados (banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  // O evento deste casamento: outra suíte ou rodada no mesmo kore_test grava o dela.
  const weddingRefOf = (weddingId: string) =>
    app.get(WeddingPseudonymizer).weddingRef({ weddingId });
  const exportGuests = (cookie: string, weddingId: string, query: Record<string, string>) =>
    request(app.getHttpServer())
      .get(`/v1/weddings/${weddingId}/guests/export`)
      .query(query)
      .set('Cookie', cookie)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      });
  const createParty = async (cookie: string, weddingId: string, body: object) =>
    (
      await request(app.getHttpServer())
        .post(`/v1/weddings/${weddingId}/parties`)
        .set('Cookie', cookie)
        .set('Origin', APP_ORIGIN)
        .send(body)
        .expect(201)
    ).body as { id: string; guests: { id: string }[] };

  /** As linhas da primeira aba, com o tipo de cada célula. */
  async function sheetOf(body: Buffer): Promise<{ rows: string[][]; types: ExcelJS.ValueType[] }> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(body as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    const rows: string[][] = [];
    const types: ExcelJS.ValueType[] = [];
    sheet.eachRow((row) => {
      const values: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell) => {
        values.push(
          typeof cell.value === 'string'
            ? cell.value
            : cell.value === null
              ? ''
              : JSON.stringify(cell.value),
        );
        if (cell.value !== null) types.push(cell.type);
      });
      rows.push(values);
    });
    return { rows, types };
  }

  /**
   * Ana e Marcos: Família Moreira (Jorge, Célia confirmados; Pedro pendente,
   * com a tag Pajens), Padrinhos (Leonardo, com telefone; 1 vaga vazia) e Ávila.
   */
  async function anaWedding() {
    const ana = await signedInUser({ app, name: 'Ana' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    const familiaDaAna = await db.tag.create({ data: { weddingId, name: 'Família da Ana' } });
    const pajens = await db.tag.create({ data: { weddingId, name: 'Pajens' } });
    const moreira = await createParty(ana.cookie, weddingId, {
      name: 'Família Moreira',
      guests: [
        { name: 'Jorge Moreira', ageGroup: 'adult' },
        { name: 'Célia Moreira', ageGroup: 'adult' },
        { name: 'Pedro Moreira', ageGroup: 'child' },
      ],
      tagIds: [familiaDaAna.id],
    });
    await db.guest.updateMany({
      where: { id: { in: [moreira.guests[0].id, moreira.guests[1].id] } },
      data: { rsvpStatus: 'confirmed' },
    });
    await db.guest.update({
      where: { id: moreira.guests[0].id },
      data: { dietaryRestriction: 'sem glúten' },
    });
    await db.guestTag.createMany({
      data: [
        { weddingId, guestId: moreira.guests[2].id, tagId: familiaDaAna.id },
        { weddingId, guestId: moreira.guests[2].id, tagId: pajens.id },
      ],
    });
    await createParty(ana.cookie, weddingId, {
      name: 'Padrinhos',
      guests: [{ name: 'Leonardo Castro', phone: '+5519998761402' }],
      plusOneSlots: 1,
    });
    await createParty(ana.cookie, weddingId, { name: 'Ávila', guests: [{ name: '=SOMA(A1:A2)' }] });
    const { slug } = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    return { ana, juliana, weddingId, slug: slug as string, pajens, familiaDaAna };
  }

  it('RN01, RN02 e RN04 - o Excel dos confirmados com as colunas padrão, só texto, sem cache', async () => {
    const { ana, weddingId, slug } = await anaWedding();

    const response = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'confirmed',
      columns: DEFAULT_COLUMNS,
    }).expect(200);

    expect(response.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(response.headers['cache-control']).toBe('no-store');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
      new Date(),
    );
    const fileName = `convidados-${slug}-${today}.xlsx`;
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="${fileName}"; filename*=UTF-8''${fileName}`,
    );
    const { rows, types } = await sheetOf(response.body as Buffer);
    expect(rows).toEqual([
      ['Nome', 'Grupo', 'Faixa etária', 'Restrição alimentar', 'Resposta'],
      ['Jorge Moreira', 'Família Moreira', 'Adulto', 'sem glúten', 'Confirmado'],
      ['Célia Moreira', 'Família Moreira', 'Adulto', '', 'Confirmado'],
    ]);
    expect(types.every((type) => type === ExcelJS.ValueType.String)).toBe(true);
  });

  it('RN02 e RN03 - Todos sai na ordem dos grupos (sem acento) e do grupo, sem a vaga vazia', async () => {
    const { ana, weddingId } = await anaWedding();

    const response = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'party,name',
    }).expect(200);

    // As colunas seguem a ordem da tela (Nome, Grupo), não a do pedido.
    expect((await sheetOf(response.body as Buffer)).rows).toEqual([
      ['Nome', 'Grupo'],
      ['=SOMA(A1:A2)', 'Ávila'],
      ['Jorge Moreira', 'Família Moreira'],
      ['Célia Moreira', 'Família Moreira'],
      ['Pedro Moreira', 'Família Moreira'],
      ['Leonardo Castro', 'Padrinhos'],
    ]);
  });

  it('RN02 e RN04 - por tag: o convidado com a tag ou num grupo com a tag; a coluna Tags junta as do grupo e as dele, sem repetir', async () => {
    const { ana, weddingId, pajens, familiaDaAna } = await anaWedding();

    const byPajens = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'tag',
      tag: pajens.id,
      columns: 'name,tags',
    }).expect(200);
    expect((await sheetOf(byPajens.body as Buffer)).rows.slice(1)).toEqual([
      ['Pedro Moreira', 'Família da Ana, Pajens'],
    ]);

    const byFamilia = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'tag',
      tag: familiaDaAna.id,
      columns: 'name',
    }).expect(200);
    expect((await sheetOf(byFamilia.body as Buffer)).rows).toHaveLength(4);
  });

  it('RN04 e RN05 - o telefone só sai com a coluna marcada, inteiro, como texto; a célula com "=" é texto', async () => {
    const { ana, weddingId } = await anaWedding();

    const without = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'name',
    }).expect(200);
    expect(JSON.stringify((await sheetOf(without.body as Buffer)).rows)).not.toContain('5519');

    const withPhone = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'phone,name',
    }).expect(200);
    const { rows, types } = await sheetOf(withPhone.body as Buffer);
    expect(rows[0]).toEqual(['Nome', 'Telefone']);
    expect(rows).toContainEqual(['Leonardo Castro', '+5519998761402']);
    expect(rows).toContainEqual(['=SOMA(A1:A2)', '']);
    expect(types.every((type) => type === ExcelJS.ValueType.String)).toBe(true);
  });

  it('RN08 - o log registra a exportação sem a lista; com Restrição alimentar, o evento exportacao_buffet; sem ela, não', async () => {
    const { ana, juliana, weddingId } = await anaWedding();

    await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'confirmed',
      columns: DEFAULT_COLUMNS,
    }).expect(200);
    const [log] = await db.applicationLog.findMany({
      where: { weddingId, action: 'guests.exported' },
    });
    expect(log).toMatchObject({
      actorUserId: ana.userId,
      data: {
        format: 'xlsx',
        who: 'confirmed',
        columns: ['name', 'party', 'ageGroup', 'dietaryRestriction', 'rsvp'],
        guests: 2,
      },
    });
    expect(JSON.stringify(log)).not.toMatch(/Moreira|glúten/);
    const latestEvent = () =>
      db.productEvent.findFirst({
        where: { name: 'exportacao_buffet', weddingRef: weddingRefOf(weddingId) },
        orderBy: { createdAt: 'desc' },
      });
    expect((await latestEvent())?.props).toEqual({
      formato: 'xlsx',
      quem: 'owner',
      filtro: 'confirmed',
    });

    const before = await db.productEvent.count({ where: { name: 'exportacao_buffet' } });
    await exportGuests(juliana.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'name,phone',
    }).expect(200);
    expect(await db.productEvent.count({ where: { name: 'exportacao_buffet' } })).toBe(before);
    await exportGuests(juliana.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'dietaryRestriction',
    }).expect(200);
    expect((await latestEvent())?.props).toEqual({
      formato: 'xlsx',
      quem: 'collaborator',
      filtro: 'all',
    });
  });

  it('RN01 e RN09 - o PDF para o cerimonial: application/pdf, o nome com .pdf, sem cache, e o evento com formato pdf', async () => {
    const { ana, weddingId, slug, pajens } = await anaWedding();

    const response = await exportGuests(ana.cookie, weddingId, {
      format: 'pdf',
      who: 'tag',
      tag: pajens.id,
      columns: DEFAULT_COLUMNS,
    }).expect(200);

    expect(response.headers['content-type']).toBe('application/pdf');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-disposition']).toMatch(
      new RegExp(`filename="convidados-${slug}-\\d{4}-\\d{2}-\\d{2}\\.pdf"`),
    );
    const raw = (response.body as Buffer).toString('latin1');
    expect(raw.startsWith('%PDF-')).toBe(true);
    expect(raw).toMatch(/NunitoSans/);
    const latestEvent = await db.productEvent.findFirst({
      where: { name: 'exportacao_buffet', weddingRef: weddingRefOf(weddingId) },
      orderBy: { createdAt: 'desc' },
    });
    expect(latestEvent?.props).toEqual({ formato: 'pdf', quem: 'owner', filtro: 'tag' });
    const [log] = await db.applicationLog.findMany({
      where: { weddingId, action: 'guests.exported' },
    });
    expect(log.data).toMatchObject({ format: 'pdf', who: 'tag', tagId: pajens.id, guests: 1 });
  });

  it('RN08 - o tag= da URL só vai para o log com who=tag', async () => {
    const { ana, weddingId, pajens } = await anaWedding();

    await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      tag: pajens.id,
      columns: 'name',
    }).expect(200);

    const [log] = await db.applicationLog.findMany({
      where: { weddingId, action: 'guests.exported' },
    });
    expect(log.data).not.toHaveProperty('tagId');
    expect(log.data).toMatchObject({ who: 'all', guests: 5 });
  });

  it('casos de borda - filtro sem ninguém dá 409 NOTHING_TO_EXPORT', async () => {
    const ana = await signedInUser({ app, name: 'Ana' });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    await createParty(ana.cookie, weddingId, { name: 'A', guests: [{ name: 'Ana' }] });

    const response = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'confirmed',
      columns: 'name',
    }).expect(409);

    expect(JSON.parse((response.body as Buffer).toString()).error).toBe('NOTHING_TO_EXPORT');
  });

  it('RN02 e RN04 - tag na lixeira, tag ausente, coluna fora da lista e sem coluna dão 400', async () => {
    const { ana, weddingId, pajens } = await anaWedding();
    await db.tag.update({ where: { id: pajens.id }, data: { deletedAt: new Date() } });

    const queries: Record<string, string>[] = [
      { format: 'xlsx', who: 'tag', tag: pajens.id, columns: 'name' },
      { format: 'xlsx', who: 'tag', columns: 'name' },
      { format: 'xlsx', who: 'all', columns: 'name,email' },
      { format: 'xlsx', who: 'all', columns: '' },
    ];
    for (const query of queries) await exportGuests(ana.cookie, weddingId, query).expect(400);
  });

  it('RN07 - sem vínculo, o casamento não existe', async () => {
    const { weddingId } = await anaWedding();
    const stranger = await signedInUser({ app, name: 'Estranha' });

    await exportGuests(stranger.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'name',
    }).expect(404);
  });

  it('RN07 - a dona de outro casamento não exporta este (404), e a tag de outro casamento é recusada (400)', async () => {
    const first = await anaWedding();
    const second = await anaWedding();
    const json = (body: Buffer) =>
      JSON.parse(body.toString('utf8')) as {
        error: string;
        errors?: { path: string; code: string }[];
      };

    const foreign = await exportGuests(second.ana.cookie, first.weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'name',
    }).expect(404);
    expect(json(foreign.body as Buffer).error).toBe('WEDDING_NOT_FOUND');

    const foreignTag = await exportGuests(first.ana.cookie, first.weddingId, {
      format: 'xlsx',
      who: 'tag',
      tag: second.pajens.id,
      columns: 'name',
    }).expect(400);
    expect(json(foreignTag.body as Buffer).errors).toEqual([
      { path: 'tag', code: 'TAG_NOT_FOUND', params: {} },
    ]);
  });

  it('Lixeira RN01 - quem está na lixeira não sai no arquivo: nem o grupo inteiro, nem o convidado que foi sozinho', async () => {
    const { ana, weddingId } = await anaWedding();
    const trash = (url: string) =>
      request(app.getHttpServer())
        .delete(url)
        .set('Cookie', ana.cookie)
        .set('Origin', APP_ORIGIN)
        .expect(200);
    const padrinhos = await db.party.findFirstOrThrow({ where: { weddingId, name: 'Padrinhos' } });
    const pedro = await db.guest.findFirstOrThrow({ where: { weddingId, name: 'Pedro Moreira' } });
    await trash(`/v1/weddings/${weddingId}/parties/${padrinhos.id}`);
    await trash(`/v1/weddings/${weddingId}/guests/${pedro.id}`);

    const response = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'name,party',
    }).expect(200);

    const names = (await sheetOf(response.body as Buffer)).rows.flat();
    expect(names).toContain('Jorge Moreira');
    for (const gone of ['Leonardo Castro', 'Padrinhos', 'Pedro Moreira'])
      expect(names).not.toContain(gone);
  });

  /**
   * Em Manaus: Sandra (confirmada, Mesa 4, chegou 16:10), Otávio (recusou, Mesa 4),
   * Gabriel (pendente, sem mesa), uma vaga sem nome na Mesa 4, Larissa
   * (recusou) e, na lixeira, uma pessoa e um grupo inteiro.
   */
  async function doorWedding() {
    const ana = await signedInUser({ app, name: 'Ana' });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    // Fora do fuso padrão (São Paulo): a hora tem de sair no do casamento.
    await db.wedding.update({ where: { id: weddingId }, data: { timezone: 'America/Manaus' } });
    const table = await db.seatingTable.create({ data: { weddingId, name: 'Mesa 4', seats: 8 } });
    const removed = await db.seatingTable.create({
      data: { weddingId, name: 'Padrinhos', seats: 8, deletedAt: new Date() },
    });
    const nunes = await createParty(ana.cookie, weddingId, {
      name: 'Família Nunes',
      guests: [
        { name: 'Sandra' },
        { name: 'Otávio' },
        { name: 'Gabriel' },
        { name: 'Larissa' },
        { name: 'Marta Lixeira' },
      ],
      plusOneSlots: 1,
    });
    const [sandra, otavio, gabriel, larissa, marta, slot] = nunes.guests.map(({ id }) => id);
    const set = (id: string, data: Parameters<typeof db.guest.update>[0]['data']) =>
      db.guest.update({ where: { id }, data });
    await set(sandra, {
      rsvpStatus: 'confirmed',
      dietaryRestriction: 'sem lactose',
      seatingTableId: table.id,
      checkedInAt: new Date('2026-11-14T20:10:00Z'),
      checkedInByUserId: juliana.userId,
    });
    await set(otavio, { rsvpStatus: 'declined', seatingTableId: table.id });
    // A mesa removida conta como sem mesa.
    await set(gabriel, { seatingTableId: removed.id });
    await set(larissa, { rsvpStatus: 'declined' });
    await set(marta, { rsvpStatus: 'confirmed', deletedAt: new Date() });
    await set(slot, { seatingTableId: table.id });
    const gone = await createParty(ana.cookie, weddingId, {
      name: 'Grupo Apagado',
      guests: [{ name: 'Nina Lixeira' }],
    });
    await db.party.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const { slug } = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    return { ana, juliana, weddingId, slug: slug as string };
  }

  /** O que o PDF desenhou, na ordem. */
  async function drawn(run: () => Promise<request.Response>) {
    const text = jest.spyOn(PDFDocument.prototype, 'text');
    try {
      const response = await run();
      return { response, texts: text.mock.calls.map((call) => String(call[0])) };
    } finally {
      text.mockRestore();
    }
  }

  it('RN12 - Mesa e Chegou ao fim do Excel: a hora no fuso, sem quem marcou; vazia para quem recusou', async () => {
    const { ana, weddingId } = await doorWedding();

    const response = await exportGuests(ana.cookie, weddingId, {
      format: 'xlsx',
      who: 'all',
      columns: 'checkedIn,table,name',
    }).expect(200);

    const { rows } = await sheetOf(response.body as Buffer);
    expect(rows).toEqual([
      ['Nome', 'Mesa', 'Chegou'],
      ['Sandra', 'Mesa 4', '16:10'],
      ['Otávio', '', ''],
      ['Gabriel', '', ''],
      ['Larissa', '', ''],
    ]);
    expect(JSON.stringify(rows)).not.toContain('Juliana');
  });

  it('RN12 - o PDF do buffet não muda: Mesa e Chegou não saem nele; só com elas, 400', async () => {
    const { ana, weddingId } = await doorWedding();

    const { texts } = await drawn(() =>
      exportGuests(ana.cookie, weddingId, {
        format: 'pdf',
        who: 'all',
        columns: 'name,table,checkedIn',
      }).expect(200),
    );

    expect(texts).toContain('NOME');
    expect(texts).not.toContain('MESA');
    expect(texts).not.toContain('CHEGOU');
    expect(texts).not.toContain('16:10');
    await exportGuests(ana.cookie, weddingId, {
      format: 'pdf',
      who: 'all',
      columns: 'table,checkedIn',
    }).expect(400);
  });

  it('RN13 e CI RN14 - a Lista da portaria, bloqueado: confirmados, pendentes e a vaga; sem recusados, lixeira nem restrição', async () => {
    const { juliana, weddingId, slug } = await doorWedding();
    await db.wedding.update({ where: { id: weddingId }, data: { blockedAt: new Date() } });

    const { response, texts } = await drawn(() =>
      exportGuests(juliana.cookie, weddingId, { format: 'door_list' }).expect(200),
    );

    expect(response.headers['content-type']).toBe('application/pdf');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-disposition']).toContain(
      `filename="lista-da-portaria-${slug}-`,
    );
    expect((response.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const byName = texts.slice(texts.indexOf('Por nome') + 5, texts.indexOf('Por mesa'));
    expect(byName).toEqual([
      ...['Acompanhante', 'Família Nunes', 'Mesa 4'],
      ...['Gabriel', 'Família Nunes', 'Sem mesa'],
      ...['Sandra', 'Família Nunes', 'Mesa 4'],
    ]);
    const end = texts.findIndex((value) => value.startsWith('Esta lista tem dados'));
    expect(texts.slice(texts.indexOf('Por mesa') + 5, end)).toEqual([
      'Mesa 4',
      ...['Sandra', 'Família Nunes', 'Mesa 4'],
      ...['Acompanhante', 'Família Nunes', 'Mesa 4'],
      'Sem mesa',
      ...['Gabriel', 'Família Nunes', 'Sem mesa'],
    ]);
    const all = texts.join('|');
    for (const absent of ['Otávio', 'Larissa', 'Lixeira', 'Apagado', 'lactose', 'Padrinhos'])
      expect(all).not.toContain(absent);
  });

  it('RN08 - a Lista da portaria vai para o log sem a lista e não conta como exportação do buffet', async () => {
    const { ana, weddingId } = await doorWedding();

    await exportGuests(ana.cookie, weddingId, { format: 'door_list' }).expect(200);

    const logs = await db.applicationLog.findMany({
      where: { weddingId, action: 'guests.exported' },
    });
    expect(logs.map(({ actorUserId, data }) => ({ actorUserId, data }))).toEqual([
      { actorUserId: ana.userId, data: { format: 'door_list', guests: 3 } },
    ]);
    expect(
      await db.productEvent.count({
        where: { name: 'exportacao_buffet', weddingRef: weddingRefOf(weddingId) },
      }),
    ).toBe(0);
  });

  it('RN13 e RN07 - ninguém confirmado nem pendente: 409; sem vínculo: 404', async () => {
    const { ana, weddingId } = await doorWedding();
    const estranha = await signedInUser({ app, name: 'Estranha' });
    await exportGuests(estranha.cookie, weddingId, { format: 'door_list' }).expect(404);
    await db.guest.updateMany({ where: { weddingId }, data: { rsvpStatus: 'declined' } });

    const response = await exportGuests(ana.cookie, weddingId, { format: 'door_list' }).expect(409);

    expect(JSON.parse((response.body as Buffer).toString()).error).toBe('NOTHING_TO_EXPORT');
  });

  it('RN02 e RN04 - Excel e PDF seguem exigindo o filtro e as colunas', async () => {
    const { ana, weddingId } = await doorWedding();

    for (const format of ['xlsx', 'pdf']) {
      await exportGuests(ana.cookie, weddingId, { format, columns: 'name' }).expect(400);
      await exportGuests(ana.cookie, weddingId, { format, who: 'all' }).expect(400);
    }
  });
});
