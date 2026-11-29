import { maskBrazilianMobile, normalizeBrazilianMobile } from './brazilian-mobile';
import { maskTaxId, normalizeTaxId } from './tax-id';

export const PIX_KEY_TYPES = ['cpf', 'cnpj', 'email', 'phone', 'random'] as const;
export type PixKeyType = (typeof PIX_KEY_TYPES)[number];

/** O limite do e-mail como chave no DICT. */
const EMAIL_KEY_MAX = 77;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RANDOM_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A chave Pix no formato do DICT, a mesma para o casal e o indicador: CPF e
 * CNPJ só com os dígitos (o CNPJ alfanumérico em maiúsculas), e-mail em
 * minúsculas (até 77 caracteres), celular do Brasil em E.164 e a aleatória
 * (EVP) como UUID em minúsculas. Nulo se inválida.
 */
export function normalizePixKey({
  type,
  value,
}: {
  type: PixKeyType;
  value: string;
}): string | null {
  const raw = value.trim();
  switch (type) {
    case 'cpf':
    case 'cnpj':
      return normalizeTaxId({ type, value: raw });
    case 'email': {
      const email = raw.toLowerCase();
      return email.length <= EMAIL_KEY_MAX && EMAIL.test(email) ? email : null;
    }
    case 'phone':
      return normalizeBrazilianMobile({ value: raw });
    case 'random': {
      const key = raw.toLowerCase();
      return RANDOM_KEY.test(key) ? key : null;
    }
  }
}

/**
 * A máscara da chave (decisão 244(2)), sobre o valor já normalizado: CPF e CNPJ
 * como no `maskTaxId`, e-mail com as 3 primeiras letras e o domínio
 * ("jul***@pradoassessoria.com.br"), celular "(19) 9****-3310" e a aleatória
 * com os 4 primeiros e os 4 últimos ("a1b2…c3d4").
 */
export function maskPixKey({ type, value }: { type: PixKeyType; value: string }): string {
  switch (type) {
    case 'cpf':
    case 'cnpj':
      return maskTaxId({ type, value });
    case 'email': {
      const at = value.lastIndexOf('@');
      return `${[...value.slice(0, at)].slice(0, 3).join('')}***${value.slice(at)}`;
    }
    case 'phone':
      return maskBrazilianMobile({ e164: value });
    case 'random':
      return `${value.slice(0, 4)}…${value.slice(-4)}`;
  }
}

/**
 * O tipo e a chave lida de um código Pix (Chave Pix do casal RN03): no código, o
 * celular vem com "+55", então 11 dígitos são um CPF. Nulo se não for chave de
 * nenhum tipo.
 */
export function detectPixKey({
  value,
}: {
  value: string;
}): { type: PixKeyType; key: string } | null {
  const raw = value.trim();
  const type = detectType(raw);
  if (!type) return null;
  const key = normalizePixKey({ type, value: raw });
  return key ? { type, key } : null;
}

function detectType(value: string): PixKeyType | null {
  if (value.includes('@')) return 'email';
  if (value.startsWith('+')) return 'phone';
  if (RANDOM_KEY.test(value.toLowerCase())) return 'random';
  if (/^\d{11}$/.test(value)) return 'cpf';
  if (/^[0-9A-Za-z]{12}\d{2}$/.test(value)) return 'cnpj';
  return null;
}
