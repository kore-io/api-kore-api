/**
 * O relógio da janela do evento no site (Mesa e QR no site RN04, RN05 e RN07).
 * Só a janela: cookies e prazos seguem o relógio de sempre. Trocado no teste.
 */
export interface SiteClock {
  now(): Date;
}

export const SITE_CLOCK = Symbol('SiteClock');

export const systemSiteClock: SiteClock = { now: () => new Date() };
