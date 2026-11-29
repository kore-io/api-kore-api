import { maskPixKey, normalizePixKey, type PixKeyType } from './pix-key';

const normalize = (type: PixKeyType, value: string) => normalizePixKey({ type, value });
const masked = (type: PixKeyType, value: string) =>
  maskPixKey({ type, value: normalize(type, value)! });

describe('Chave Pix no formato do DICT (Chave Pix do casal RN02 e RN16; Repasse RN03)', () => {
  it('RN02 - CPF e CNPJ ficam só com o número, com os verificadores', () => {
    expect(normalize('cpf', ' 529.982.247-25 ')).toBe('52998224725');
    expect(normalize('cpf', '529.982.247-24')).toBeNull();
    expect(normalize('cnpj', '11.222.333/0001-81')).toBe('11222333000181');
    expect(normalize('cnpj', '11.222.333/0001-82')).toBeNull();
  });

  it('RN02 - e-mail em minúsculas, até 77 caracteres', () => {
    expect(normalize('email', ' Juliana@PradoAssessoria.com.br ')).toBe(
      'juliana@pradoassessoria.com.br',
    );
    const longest = `${'a'.repeat(65)}@exemplo.com`;
    expect(longest).toHaveLength(77);
    expect(normalize('email', longest)).toBe(longest);
    expect(normalize('email', `a${longest}`)).toBeNull();
    expect(normalize('email', 'sem-arroba')).toBeNull();
  });

  it.each([
    '(19) 99999-3310',
    '19999993310',
    '019 99999-3310',
    '+55 19 99999-3310',
    '+5519999993310',
    '5519999993310',
  ])('RN02 - o celular "%s" vai em E.164', (value) => {
    expect(normalize('phone', value)).toBe('+5519999993310');
  });

  it('RN02 - o DDD 55 não é confundido com o código do país', () => {
    expect(normalize('phone', '(55) 99999-3310')).toBe('+5555999993310');
  });

  it.each([
    ['+351 912 345 678', 'outro país'],
    ['+1 212 555 0100', 'outro país, 11 dígitos'],
    ['(19) 3234-5678', 'fixo'],
    ['(19) 89999-3310', '11 dígitos sem o 9'],
    ['+55 19 3234-5678', 'fixo com +55'],
    ['(10) 99999-3310', 'DDD com zero'],
    ['(23) 99999-3310', 'DDD que não existe'],
    ['(52) 99999-3310', 'DDD que não existe'],
    ['99999-3310', 'sem DDD'],
    ['199999933100', '12 dígitos'],
    ['+19999993310', '"+" sem o 55'],
    ['', 'vazio'],
  ])('RN02 - recusa o telefone "%s" (%s)', (value) => {
    expect(normalize('phone', value)).toBeNull();
  });

  it('RN02 - a aleatória é um UUID em minúsculas', () => {
    expect(normalize('random', 'A1B2C3D4-E5F6-4A7B-8C9D-0E1F2A3BC3D4')).toBe(
      'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3bc3d4',
    );
    expect(normalize('random', 'nao-e-uuid')).toBeNull();
  });

  it('RN16 - a máscara de cada tipo, sem a chave inteira', () => {
    expect(masked('cpf', '529.982.247-25')).toBe('***.982.247-**');
    expect(masked('cnpj', '11.222.333/0001-81')).toBe('**.222.333/0001-**');
    expect(masked('email', 'ana.moreira@gmail.com')).toBe('ana***@gmail.com');
    expect(masked('phone', '(19) 99999-3310')).toBe('(19) 9****-3310');
    expect(masked('random', 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3bc3d4')).toBe('a1b2…c3d4');
  });
});
