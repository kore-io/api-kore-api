const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;

/**
 * O corpo em texto, sem os ids: eles são sorteados, e um número curto que não devia sair
 * ("50000") aparece dentro de um deles de vez em quando.
 */
export const textWithoutIds = (body: unknown): string => JSON.stringify(body).replace(UUID, '');
