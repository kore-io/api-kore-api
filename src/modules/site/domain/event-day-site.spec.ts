import { isAfterEventWindow, isWithinEventWindow, siteTable } from './event-day-site';

const seat = (name: string, table: string | null) => ({ name, table });
const wedding = { eventDate: '2026-11-14', timezone: 'America/Sao_Paulo' };
/** Hora de São Paulo (UTC-3). */
const at = (local: string) => new Date(`${local}:00-03:00`);

describe('siteTable (Mesa e QR no site)', () => {
  it('RN03 - grupo junto: uma linha com a mesa', () => {
    expect(siteTable({ confirmed: [seat('Luiz', 'Mesa 7'), seat('Célia', 'Mesa 7')] })).toEqual({
      together: 'Mesa 7',
    });
  });

  it('RN03 - grupo de uma pessoa: o mesmo cartão', () => {
    expect(siteTable({ confirmed: [seat('Luiz', 'Padrinhos')] })).toEqual({
      together: 'Padrinhos',
    });
  });

  it('RN03 - grupo dividido: nome por nome', () => {
    expect(siteTable({ confirmed: [seat('Luiz', 'Mesa 7'), seat('Pedro', 'Crianças')] })).toEqual({
      guests: [seat('Luiz', 'Mesa 7'), seat('Pedro', 'Crianças')],
    });
  });

  it('RN03 e decisão 406(10) - quem marcou Vou sem mesa fica fora e desfaz o "junto"', () => {
    expect(
      siteTable({
        confirmed: [seat('Luiz', 'Mesa 7'), seat('Célia', 'Mesa 7'), seat('Pedro', null)],
      }),
    ).toEqual({ guests: [seat('Luiz', 'Mesa 7'), seat('Célia', 'Mesa 7')] });
  });

  it('RN03 - ninguém com mesa para mostrar: sem cartão', () => {
    expect(siteTable({ confirmed: [seat('Luiz', null)] })).toBeNull();
    expect(siteTable({ confirmed: [] })).toBeNull();
  });
});

describe('a janela no site (Mesa e QR no site)', () => {
  it.each([
    ['2026-11-12T23:59', false, false],
    ['2026-11-13T00:00', true, false],
    ['2026-11-15T11:59', true, false],
    ['2026-11-15T12:00', false, true],
  ])('RN04 e RN05 - em %s: dentro %s, depois %s', (local, within, after) => {
    expect(isWithinEventWindow({ ...wedding, now: at(local) })).toBe(within);
    expect(isAfterEventWindow({ ...wedding, now: at(local) })).toBe(after);
  });

  it('RN04 e RN05 - sem data: nunca dentro e nunca depois', () => {
    const noDate = { eventDate: null, timezone: 'America/Sao_Paulo', now: at('2026-11-14T12:00') };
    expect(isWithinEventWindow(noDate)).toBe(false);
    expect(isAfterEventWindow(noDate)).toBe(false);
  });

  it('RN04 e decisão 407 - fuso nulo vale São Paulo', () => {
    const noZone = { eventDate: '2026-11-14', timezone: null };
    expect(isWithinEventWindow({ ...noZone, now: at('2026-11-12T23:59') })).toBe(false);
    expect(isWithinEventWindow({ ...noZone, now: at('2026-11-13T00:00') })).toBe(true);
  });
});
