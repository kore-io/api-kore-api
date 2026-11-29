/**
 * O BR Code do Pix estático (Chave Pix do casal RN03 e RN17), conforme o Manual
 * do BR Code (2.0.1) e o Manual de Padrões para Iniciação do Pix (2.10.0, 2.5 e
 * 2.6) do Banco Central: uma sequência de campos "id, tamanho, valor".
 */

/** O identificador do Pix no campo 26 (sem diferença de caixa na leitura). */
const PIX_GUI = 'br.gov.bcb.pix';
/** O teto de um campo do EMV, e o do campo 26. */
const FIELD_MAX = 99;
/** Os cortes do nome (campo 59) e da cidade (campo 60) no código. */
export const BR_CODE_NAME_MAX = 25;
export const BR_CODE_CITY_MAX = 15;
/** O valor (campo 54) tem até 13 caracteres. */
const AMOUNT_MAX_LENGTH = 13;

/**
 * Só o que vai ao código (RN17): sem acentos, só letras latinas, números e um
 * espaço entre as palavras, cortado no limite do campo.
 */
export function brCodeText({ value, max }: { value: string; max: number }): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** CRC16-CCITT-FALSE (polinômio 0x1021, início 0xFFFF), em 4 hexadecimais maiúsculos. */
export function crc16({ text }: { text: string }): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function field(id: string, value: string): string {
  if (value.length === 0 || value.length > FIELD_MAX)
    throw new RangeError(`BR Code: campo ${id} fora do tamanho.`);
  return `${id}${String(value.length).padStart(2, '0')}${value}`;
}

/** "450.00": ponto, 2 casas, sem milhar. */
function amountText({ amountCents }: { amountCents: number }): string {
  if (!Number.isInteger(amountCents) || amountCents <= 0)
    throw new RangeError('BR Code: o valor é um inteiro positivo de centavos.');
  const text = `${Math.floor(amountCents / 100)}.${String(amountCents % 100).padStart(2, '0')}`;
  if (text.length > AMOUNT_MAX_LENGTH) throw new RangeError('BR Code: valor grande demais.');
  return text;
}

/**
 * O copia e cola de um Pix estático (RN17): campos em ordem crescente, sem o
 * 01 (o valor não torna o código de uso único) e sem a descrição (26-02); o
 * txid é "***". A chave já vem no formato do DICT.
 */
export function buildBrCode({
  key,
  holderName,
  city,
  amountCents,
}: {
  key: string;
  holderName: string;
  city: string;
  amountCents?: number;
}): string {
  const payload = [
    field('00', '01'),
    field('26', field('00', PIX_GUI) + field('01', key)),
    field('52', '0000'),
    field('53', '986'),
    ...(amountCents === undefined ? [] : [field('54', amountText({ amountCents }))]),
    field('58', 'BR'),
    field('59', brCodeText({ value: holderName, max: BR_CODE_NAME_MAX })),
    field('60', brCodeText({ value: city, max: BR_CODE_CITY_MAX })),
    field('62', field('05', '***')),
    // O CRC cobre tudo, inclusive o id e o tamanho dele.
    '6304',
  ].join('');
  return payload + crc16({ text: payload });
}

/** Os campos de um nível, ou nulo se os tamanhos não fecham ou um id se repete. */
function parseFields(text: string): Map<string, string> | null {
  const fields = new Map<string, string>();
  let at = 0;
  while (at < text.length) {
    const header = /^(\d{2})(\d{2})/.exec(text.slice(at, at + 4));
    if (!header) return null;
    const [, id, size] = header;
    const value = text.slice(at + 4, at + 4 + Number(size));
    if (value.length !== Number(size) || fields.has(id)) return null;
    fields.set(id, value);
    at += 4 + value.length;
  }
  return fields;
}

export type ParsedBrCode =
  | { result: 'static'; key: string; holderName: string; city: string }
  /** Cobrança de um prestador: traz o endereço (26-25), não a chave. */
  | { result: 'dynamic' }
  | { result: 'invalid' };

/**
 * Lê um copia e cola (RN03): confere o CRC e os campos, acha o arranjo Pix
 * (campo 26; o manual permite de 26 a 51) e devolve a chave, o nome e a cidade
 * como estão no código.
 */
export function parseBrCode({ payload }: { payload: string }): ParsedBrCode {
  const invalid: ParsedBrCode = { result: 'invalid' };
  const code = payload.trim();
  const crc = /6304([0-9A-Fa-f]{4})$/.exec(code);
  if (!crc || crc16({ text: code.slice(0, -4) }) !== crc[1].toUpperCase()) return invalid;
  const root = parseFields(code);
  if (!root || root.get('00') !== '01') return invalid;

  for (let id = 26; id <= 51; id++) {
    const account = parseFields(root.get(String(id)) ?? '');
    if (account?.get('00')?.toLowerCase() !== PIX_GUI) continue;
    const key = account.get('01');
    if (!key) return account.has('25') ? { result: 'dynamic' } : invalid;
    const holderName = root.get('59')?.trim();
    const city = root.get('60')?.trim();
    return holderName && city ? { result: 'static', key, holderName, city } : invalid;
  }
  return invalid;
}
