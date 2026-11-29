import { cleanLine } from './clean-line';

describe('cleanLine (Chave Pix do casal RN02)', () => {
  it('RN02 - quebras viram espaço e os caracteres invisíveis saem', () => {
    expect(cleanLine({ value: '  Ana\r\n\tBeatriz‮​\u0000  Moreira ' })).toBe(
      'Ana Beatriz Moreira',
    );
  });

  it('RN02 - acentos, apóstrofo e sinais ficam como vieram', () => {
    expect(cleanLine({ value: "D'Ávila & <Filhos> 😀" })).toBe("D'Ávila & <Filhos> 😀");
  });
});
