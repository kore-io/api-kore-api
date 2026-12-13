import { createHash, timingSafeEqual } from 'node:crypto';

/** Compara os resumos em tempo constante e de tamanho fixo: nem o tamanho do segredo vaza (RN09). */
export function sameSecret(received: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
  return timingSafeEqual(digest(received), digest(expected));
}
