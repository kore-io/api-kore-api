import { INestApplication } from '@nestjs/common';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import sharp from 'sharp';
import request from 'supertest';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { buildBrCode, crc16 } from '@/shared/kernel/pix/br-code';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';

const APP_ORIGIN = 'http://localhost:5173';

const DATA = {
  keyType: 'email',
  key: 'ana.moreira@gmail.com',
  holderName: 'Ana Beatriz Moreira',
  city: 'Campinas',
};
/** O copia e cola de um QR estático com os dados de Ana. */
const STATIC = buildBrCode({ key: DATA.key, holderName: DATA.holderName, city: DATA.city });

const tlv = (id: string, value: string) => `${id}${String(value.length).padStart(2, '0')}${value}`;
/** Um QR de cobrança de um prestador: o endereço no 26-25, sem a chave. */
const dynamicBody = `000201010212${tlv(
  '26',
  tlv('00', 'br.gov.bcb.pix') + tlv('25', 'pix.example.com/v2/8b3da2f39a4140d1'),
)}5204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304`;
const DYNAMIC = dynamicBody + crc16({ text: dynamicBody });

const png = (payload: string) => QRCode.toBuffer(payload, { errorCorrectionLevel: 'M', margin: 4 });
const blank = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#ffffff' } })
    .png()
    .toBuffer();

/**
 * A chave Pix do casal: preencher pelo QR e testar o QR antes de pedir (Chave
 * Pix do casal RN01, RN03, RN04, RN16, RN17 e RN19; decisões 375, D6 e T4, 379
 * e 381(9)).
 */
describe('Chave Pix do casal: ler e testar o QR (banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());

  /** Ana dona e Juliana colaboradora. Cada caso tem as suas contas (limites por usuário). */
  async function wedding() {
    const ana = await signedInUser({ app });
    const juliana = await signedInUser({ app, name: 'Juliana Prado' });
    const { weddingId } = await seedWedding({
      db,
      ownerId: ana.userId,
      collaboratorIds: [juliana.userId],
    });
    return { weddingId, ana, juliana };
  }

  const readQr = (weddingId: string, cookie: string) =>
    http()
      .post(`/v1/weddings/${weddingId}/pix-key/read-qr`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN);
  const upload = (weddingId: string, cookie: string, content: Buffer, name = 'qr.png') =>
    readQr(weddingId, cookie).attach('file', content, name);
  const preview = (weddingId: string, cookie: string, body: Record<string, unknown> = DATA) =>
    http()
      .post(`/v1/weddings/${weddingId}/pix-key/preview`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send(body);

  const nothingStored = async (weddingId: string) =>
    expect(await db.pixKey.count({ where: { weddingId } })).toBe(0);

  const olderThanRecent = (userId: string) =>
    db.session.updateMany({
      where: { userId },
      data: { authenticatedAt: new Date(Date.now() - 2 * 60 * 60_000) },
    });

  describe('Ler o QR (RN03)', () => {
    const filled = {
      keyType: 'email',
      key: DATA.key,
      holderName: DATA.holderName,
      city: DATA.city,
    };

    it.each(['png', 'jpeg', 'webp'] as const)(
      'RN03 - a imagem %s de um QR estático preenche o tipo, a chave, o titular e a cidade, sem gravar',
      async (format) => {
        const { weddingId, ana } = await wedding();
        const image = await sharp(await png(STATIC))
          [format]()
          .toBuffer();

        const read = await upload(weddingId, ana.cookie, image).expect(200);

        expect(read.body).toEqual(filled);
        expect(read.headers['cache-control']).toBe('no-store');
        await nothingStored(weddingId);
      },
    );

    it('RN03 - a foto grande, com o QR no meio e transparência, é reduzida e lida', async () => {
      const { weddingId, ana } = await wedding();
      const qr = await sharp(await png(STATIC))
        .resize(900, 900, { kernel: 'nearest' })
        .toBuffer();
      const photo = await sharp({
        create: { width: 4000, height: 3000, channels: 4, background: '#00000000' },
      })
        .composite([{ input: qr, left: 1500, top: 1000 }])
        .png()
        .toBuffer();

      expect((await upload(weddingId, ana.cookie, photo).expect(200)).body).toEqual(filled);
    });

    it('RN03 - o copia e cola preenche os mesmos campos, mesmo com a sessão antiga', async () => {
      const { weddingId, ana } = await wedding();
      await olderThanRecent(ana.userId);

      const read = await readQr(weddingId, ana.cookie)
        .send({ copyPaste: `${STATIC}\n` })
        .expect(200);

      expect(read.body).toEqual(filled);
      await nothingStored(weddingId);
    });

    it('RN03 - QR dinâmico e o que não é Pix: 422, pela imagem e pelo copia e cola', async () => {
      const { weddingId, ana } = await wedding();
      const error = async (response: request.Test) =>
        ((await response.expect(422)).body as { error: string }).error;

      expect(await error(readQr(weddingId, ana.cookie).send({ copyPaste: DYNAMIC }))).toBe(
        'PIX_QR_DYNAMIC',
      );
      expect(await error(upload(weddingId, ana.cookie, await png(DYNAMIC)))).toBe('PIX_QR_DYNAMIC');
      expect(
        await error(readQr(weddingId, ana.cookie).send({ copyPaste: 'um texto qualquer' })),
      ).toBe('PIX_QR_INVALID');
      expect(
        await error(upload(weddingId, ana.cookie, await png('https://kore.com.br/ana-e-marcos'))),
      ).toBe('PIX_QR_INVALID');
    });

    it('RN03 (decisão 381(9)) - sem QR legível, arquivo corrompido ou pixels demais: 422 PIX_QR_UNREADABLE', async () => {
      const { weddingId, ana } = await wedding();

      for (const content of [await blank(400, 400), (await png(STATIC)).subarray(0, 40)]) {
        const refused = await upload(weddingId, ana.cookie, content).expect(422);
        expect(refused.body.error).toBe('PIX_QR_UNREADABLE');
      }
    });

    it('RN03 - o mesmo QR é lido numa imagem logo abaixo de 25 milhões de pixels e recusado acima', async () => {
      const { weddingId, ana } = await wedding();
      const qr = await sharp(await png(STATIC))
        .resize(2000, 2000, { kernel: 'nearest' })
        .toBuffer();
      // Arquivos pequenos: quase tudo branco.
      const photo = (width: number) =>
        sharp({ create: { width, height: 5000, channels: 3, background: '#ffffff' } })
          .composite([{ input: qr, gravity: 'centre' }])
          .png()
          .toBuffer();

      expect((await upload(weddingId, ana.cookie, await photo(4990)).expect(200)).body).toEqual(
        filled,
      );
      const refused = await upload(weddingId, ana.cookie, await photo(5010)).expect(422);
      expect(refused.body.error).toBe('PIX_QR_UNREADABLE');
    });

    it('RN03 - acima de 4 MB: 413; outro formato pelos bytes, mesmo com nome .png: 400', async () => {
      const { weddingId, ana } = await wedding();

      const large = await upload(weddingId, ana.cookie, Buffer.alloc(5 * 1024 * 1024)).expect(413);
      expect(large.body).toMatchObject({ error: 'FILE_TOO_LARGE', maxBytes: 4 * 1024 * 1024 });

      for (const content of [Buffer.from('%PDF-1.7 não é imagem'), Buffer.from('GIF89a......')]) {
        const refused = await upload(weddingId, ana.cookie, content, 'qr.png').expect(400);
        expect(refused.body.errors).toEqual([
          { path: 'file', code: 'UNSUPPORTED_FILE_TYPE', params: {} },
        ]);
      }
    });

    it('RN03 - sem arquivo nem texto, com campo a mais ou com dois arquivos: 400', async () => {
      const { weddingId, ana } = await wedding();
      const image = await png(STATIC);

      await readQr(weddingId, ana.cookie).send({}).expect(400);
      await readQr(weddingId, ana.cookie).field('copyPaste', STATIC).expect(400);
      await readQr(weddingId, ana.cookie).attach('imagem', image, 'qr.png').expect(400);
      await upload(weddingId, ana.cookie, image).attach('file', image, 'outro.png').expect(400);
      await readQr(weddingId, ana.cookie)
        .send({ copyPaste: 'a'.repeat(1001) })
        .expect(400);
    });

    it('RN01 e RN19 - só o casal lê; a colaboradora 403, quem é de fora 404, bloqueado e exclusão agendada recusam', async () => {
      const { weddingId, ana, juliana } = await wedding();
      const stranger = await signedInUser({ app });
      const send = (cookie: string) => readQr(weddingId, cookie).send({ copyPaste: STATIC });

      expect((await send(juliana.cookie).expect(403)).body.error).toBe('ACTION_NOT_ALLOWED');
      await send(stranger.cookie).expect(404);

      await db.wedding.update({
        where: { id: weddingId },
        data: { deletionScheduledFor: new Date('2027-01-10') },
      });
      expect((await send(ana.cookie).expect(409)).body.error).toBe('WEDDING_DELETION_SCHEDULED');
      await db.wedding.update({
        where: { id: weddingId },
        data: { deletionScheduledFor: null, blockedAt: new Date() },
      });
      expect((await send(ana.cookie).expect(403)).body.error).toBe('WEDDING_BLOCKED');
    });

    it('RN03 - 20 leituras por hora por usuário; a 21ª recebe 429', async () => {
      const { weddingId, ana } = await wedding();
      const send = () => readQr(weddingId, ana.cookie).send({ copyPaste: STATIC });

      for (let read = 0; read < 20; read++) await send().expect(200);

      expect((await send().expect(429)).body.error).toBe('RATE_LIMITED');
    });
  });

  describe('Teste o QR no seu banco (RN04)', () => {
    it('RN04 e RN17 - devolve o QR em SVG e o copia e cola sem valor, sem gravar', async () => {
      const { weddingId, ana } = await wedding();

      const tested = await preview(weddingId, ana.cookie, {
        ...DATA,
        key: '  Ana.Moreira@Gmail.com ',
        holderName: 'Ana Beatriz Moreira de Conceição',
      }).expect(200);

      const { copyPaste, qrSvg } = tested.body as { copyPaste: string; qrSvg: string };
      expect(tested.headers['cache-control']).toBe('no-store');
      expect(copyPaste).toBe(
        buildBrCode({ key: DATA.key, holderName: 'Ana Beatriz Moreira de Co', city: DATA.city }),
      );
      // Sem o campo 54: depois da moeda (986) vem direto o país.
      expect(copyPaste).toContain('53039865802BR');
      const { data, info } = await sharp(Buffer.from(qrSvg), { density: 600 })
        .flatten({ background: '#ffffff' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data).toBe(copyPaste);
      await nothingStored(weddingId);
    });

    it('RN05 - com a sessão de mais de 10 minutos: 403 REAUTH_REQUIRED', async () => {
      const { weddingId, ana } = await wedding();
      await olderThanRecent(ana.userId);

      const refused = await preview(weddingId, ana.cookie).expect(403);

      expect(refused.body.error).toBe('REAUTH_REQUIRED');
    });

    it('RN01 - a colaboradora recebe ACTION_NOT_ALLOWED, mesmo com a sessão antiga', async () => {
      const { weddingId, juliana } = await wedding();
      await olderThanRecent(juliana.userId);

      const refused = await preview(weddingId, juliana.cookie).expect(403);

      expect(refused.body.error).toBe('ACTION_NOT_ALLOWED');
    });

    it('RN02 - cada campo recusado volta com o código, sem a chave na resposta', async () => {
      const { weddingId, ana } = await wedding();
      const errors = async (body: Record<string, unknown>) => {
        const refused = await preview(weddingId, ana.cookie, { ...DATA, ...body }).expect(400);
        return (refused.body.errors as { path: string; code: string }[]).map(
          ({ path, code }) => `${path}:${code}`,
        );
      };

      expect((await errors({ key: '  ', holderName: '', city: '' })).sort()).toEqual([
        'city:IS_NOT_EMPTY',
        'holderName:IS_NOT_EMPTY',
        'key:IS_NOT_EMPTY',
      ]);
      expect(await errors({ holderName: 'a'.repeat(81), city: 'a'.repeat(61) })).toEqual([
        'holderName:MAX_LENGTH',
        'city:MAX_LENGTH',
      ]);
      expect(await errors({ holderName: '★★★', city: '北京' })).toEqual([
        'holderName:HAS_LATIN_CHARACTER',
        'city:HAS_LATIN_CHARACTER',
      ]);
      expect(await errors({ keyType: 'phone', key: '+351 912 345 678' })).toEqual([
        'key:IS_PIX_KEY_OF_TYPE',
      ]);
      expect(await errors({ keyType: 'telefone' })).toContain('keyType:IS_IN');
      const refused = await preview(weddingId, ana.cookie, {
        ...DATA,
        keyType: 'cpf',
        key: '529.982.247-24',
      }).expect(400);
      expect(JSON.stringify(refused.body)).not.toContain('529.982');
      // 80 e 60 caracteres passam.
      await preview(weddingId, ana.cookie, {
        ...DATA,
        holderName: 'a'.repeat(80),
        city: 'a'.repeat(60),
      }).expect(200);
    });

    it('RN04 - 10 testes por hora por usuário; o 11º recebe 429', async () => {
      const { weddingId, ana } = await wedding();

      for (let test = 0; test < 10; test++) await preview(weddingId, ana.cookie).expect(200);

      expect((await preview(weddingId, ana.cookie).expect(429)).body.error).toBe('RATE_LIMITED');
    });
  });
});
