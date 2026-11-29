import { isValidCnpj, maskTaxId, normalizeTaxId } from './tax-id';

describe('CPF e CNPJ (Repasse RN02; Chave Pix do casal RN02; decisão 244)', () => {
  it('RN02 - CNPJ numérico e alfanumérico, com os dígitos verificadores', () => {
    expect(isValidCnpj({ value: '11.222.333/0001-81' })).toBe(true);
    expect(isValidCnpj({ value: '12.abc.345/01de-35' })).toBe(true);
    expect(isValidCnpj({ value: '11.222.333/0001-82' })).toBe(false);
    expect(isValidCnpj({ value: '00000000000000' })).toBe(false);
  });

  it('RN02 - normaliza e recusa o inválido', () => {
    expect(normalizeTaxId({ type: 'cpf', value: '529.982.247-25' })).toBe('52998224725');
    expect(normalizeTaxId({ type: 'cpf', value: '529.982.247-24' })).toBeNull();
    expect(normalizeTaxId({ type: 'cnpj', value: '12.abc.345/01de-35' })).toBe('12ABC34501DE35');
  });

  it('decisão 244(2) - as máscaras do CPF e do CNPJ', () => {
    expect(maskTaxId({ type: 'cpf', value: '52998224725' })).toBe('***.982.247-**');
    expect(maskTaxId({ type: 'cnpj', value: '11222333000181' })).toBe('**.222.333/0001-**');
  });
});
