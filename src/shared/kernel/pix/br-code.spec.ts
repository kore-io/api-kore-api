import jsQR from 'jsqr';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { brCodeText, buildBrCode, crc16, parseBrCode } from './br-code';
import { detectPixKey } from './pix-key';

/** O exemplo do QR estático do Manual de Padrões para Iniciação do Pix 2.10.0, 2.6.3. */
const MANUAL =
  '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D';
const RANDOM = '123e4567-e12b-12d1-a456-426655440000';

const tlv = (id: string, value: string) => `${id}${String(value.length).padStart(2, '0')}${value}`;
/** Um payload com o CRC certo, para os casos que o gerador não produz. */
const withCrc = (body: string) => `${body}6304${crc16({ text: `${body}6304` })}`;
const root = (account: string, extra = '') =>
  withCrc(
    `${tlv('00', '01')}${account}52040000530398${'6'}${extra}5802BR${tlv('59', 'Ana')}${tlv('60', 'Campinas')}62070503***`,
  );

/** O QR rasterizado (módulos de 8 px) e lido de volta. */
async function scan(payload: string): Promise<string | undefined> {
  const svg = await QRCode.toString(payload, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 4,
  });
  const cells = QRCode.create(payload, { errorCorrectionLevel: 'M' }).modules.size + 8;
  const { data, info } = await sharp(Buffer.from(svg), { density: 72 * 8 })
    .resize(cells * 8, cells * 8, { kernel: 'nearest' })
    .flatten({ background: '#ffffff' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data;
}

describe('BR Code do Pix estático (Chave Pix do casal RN03 e RN17)', () => {
  it('RN17 - o exemplo do manual do BCB sai igual, com o CRC dele', () => {
    expect(buildBrCode({ key: RANDOM, holderName: 'Fulano de Tal', city: 'BRASILIA' })).toBe(
      MANUAL,
    );
    expect(crc16({ text: MANUAL.slice(0, -4) })).toBe('1D3D');
  });

  it('RN17 - com valor entra o campo 54, com ponto e 2 casas, e nunca o campo 01', () => {
    const code = buildBrCode({
      key: RANDOM,
      holderName: 'Ana',
      city: 'Campinas',
      amountCents: 2_000_000,
    });
    expect(code).toContain('5303986540820000.005802BR');
    expect(code.startsWith('00020126')).toBe(true);
    expect(buildBrCode({ key: RANDOM, holderName: 'Ana', city: 'x', amountCents: 105 })).toContain(
      '54041.05',
    );
    for (const amountCents of [0, -1, 1.5])
      expect(() => buildBrCode({ key: RANDOM, holderName: 'Ana', city: 'x', amountCents })).toThrow(
        RangeError,
      );
  });

  it('RN17 - nome e cidade sem acento, cortados em 25 e 15 depois da limpeza', () => {
    const holderName = 'Conceição Aparecida Gonçalves de Albuquerque';
    expect(brCodeText({ value: holderName, max: 25 })).toBe('Conceicao Aparecida Gonca');
    const code = buildBrCode({ key: RANDOM, holderName, city: '  São José do Rio Preto - SP ' });
    expect(code).toContain('5925Conceicao Aparecida Gonca');
    expect(code).toContain('6015Sao Jose do Rio');
    // O corte não deixa espaço sobrando, e um nome de 1 letra vale.
    expect(brCodeText({ value: 'Maria  de   Lourdes', max: 6 })).toBe('Maria');
    expect(buildBrCode({ key: RANDOM, holderName: 'A', city: 'B' })).toContain('5901A6001B');
    expect(brCodeText({ value: '李 ★ 😀', max: 25 })).toBe('');
  });

  it('RN17 - o e-mail de 77 caracteres enche o campo 26 com 99; sem nome latino, não gera', () => {
    const key = `${'a'.repeat(65)}@exemplo.com`;
    const code = buildBrCode({ key, holderName: 'Ana', city: 'Campinas' });
    expect(code).toContain(`26990014br.gov.bcb.pix0177${key}`);
    expect(() => buildBrCode({ key: `a${key}`, holderName: 'Ana', city: 'x' })).toThrow(RangeError);
    expect(() => buildBrCode({ key: RANDOM, holderName: '★', city: 'x' })).toThrow(RangeError);
  });

  it('RN17 - o QR rasterizado é lido de volta com a mesma chave, o txid "***" e o CRC válido', async () => {
    const code = buildBrCode({
      key: '+5519999993310',
      holderName: 'Ana Beatriz Moreira',
      city: 'Campinas',
      amountCents: 45_000,
    });
    const read = await scan(code);
    expect(read).toBe(code);
    expect(read).toContain('62070503***');
    expect(parseBrCode({ payload: read! })).toEqual({
      result: 'static',
      key: '+5519999993310',
      holderName: 'Ana Beatriz Moreira',
      city: 'Campinas',
    });
  });

  it('RN03 - lê o copia e cola com espaços em volta, o identificador em maiúsculas e outro id de 26 a 51', () => {
    expect(parseBrCode({ payload: `\n ${MANUAL} ` })).toEqual({
      result: 'static',
      key: RANDOM,
      holderName: 'Fulano de Tal',
      city: 'BRASILIA',
    });
    const upper = tlv('27', tlv('00', 'BR.GOV.BCB.PIX') + tlv('01', RANDOM));
    expect(parseBrCode({ payload: root(upper) })).toMatchObject({ result: 'static', key: RANDOM });
  });

  it('RN03 - o subcampo 25 sem a chave é QR dinâmico', () => {
    const dynamic = tlv(
      '26',
      tlv('00', 'br.gov.bcb.pix') + tlv('25', 'pix.example.com/v2/8b3da2f39a4140d1'),
    );
    expect(parseBrCode({ payload: root(dynamic) })).toEqual({ result: 'dynamic' });
  });

  it.each([
    ['um texto qualquer', 'presente do casamento'],
    ['vazio', ''],
    ['o CRC trocado', `${MANUAL.slice(0, -4)}0000`],
    ['um caractere mudado', MANUAL.replace('Fulano', 'Fulana')],
    ['o tamanho de um campo errado', withCrc(`000201269900145802BR`)],
    ['outro arranjo', root(tlv('26', tlv('00', 'com.exemplo') + tlv('01', 'x')))],
    ['o Pix sem chave nem endereço', root(tlv('26', tlv('00', 'br.gov.bcb.pix')))],
    ['sem o nome', withCrc(`000201${tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', RANDOM))}`)],
  ])('RN03 - %s não é um Pix', (_, payload) => {
    expect(parseBrCode({ payload })).toEqual({ result: 'invalid' });
  });

  it.each([
    ['ana@exemplo.com', 'email'],
    ['+5519999993310', 'phone'],
    ['52998224725', 'cpf'],
    ['11222333000181', 'cnpj'],
    ['12ABC34501DE35', 'cnpj'],
    [RANDOM, 'random'],
  ])('RN03 - o tipo da chave "%s" é %s', (value, type) => {
    expect(detectPixKey({ value })).toMatchObject({ type });
  });

  it('RN02 e RN03 - o que não é chave de nenhum tipo é recusado', () => {
    for (const value of ['+351912345678', '52998224724', 'abc', ''])
      expect(detectPixKey({ value })).toBeNull();
  });
});
