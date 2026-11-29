import { isValidCpf } from './cpf';

export type TaxIdType = 'cpf' | 'cnpj';

/** O valor de um caractere do CNPJ alfanumérico (código ASCII − 48). */
const cnpjValue = (char: string): number => char.charCodeAt(0) - 48;

const normalizeCnpj = ({ value }: { value: string }): string =>
  value.replace(/[.\-/\s]/g, '').toUpperCase();

/**
 * CNPJ válido, numérico ou alfanumérico (12 posições com dígitos ou letras
 * maiúsculas e os 2 dígitos verificadores, módulo 11). Aceita com ou sem
 * pontuação.
 */
export function isValidCnpj({ value }: { value: string }): boolean {
  const cnpj = normalizeCnpj({ value });
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const checkDigit = (length: number): number => {
    let weight = 2;
    let sum = 0;
    for (let index = length - 1; index >= 0; index--) {
      sum += cnpjValue(cnpj[index]) * weight;
      weight = weight === 9 ? 2 : weight + 1;
    }
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return checkDigit(12) === Number(cnpj[12]) && checkDigit(13) === Number(cnpj[13]);
}

/** Só os dígitos do CPF; o CNPJ sem pontuação e em maiúsculas. Nulo se inválido. */
export function normalizeTaxId({ type, value }: { type: TaxIdType; value: string }): string | null {
  if (type === 'cpf') return isValidCpf({ value }) ? value.replace(/\D/g, '') : null;
  return isValidCnpj({ value }) ? normalizeCnpj({ value }) : null;
}

/**
 * A máscara do CPF ou do CNPJ (decisão 244(2)): CPF "***.456.789-**", CNPJ
 * "**.345.678/0001-**". Recebe o valor já normalizado.
 */
export function maskTaxId({ type, value }: { type: TaxIdType; value: string }): string {
  if (type === 'cpf') return `***.${value.slice(3, 6)}.${value.slice(6, 9)}-**`;
  return `**.${value.slice(2, 5)}.${value.slice(5, 8)}/${value.slice(8, 12)}-**`;
}
