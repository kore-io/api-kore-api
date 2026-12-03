export class DeadlineExceededError extends Error {
  override name = 'DeadlineExceededError';
}

/**
 * Espera a promessa até o prazo; passado ele, DeadlineExceededError. O trabalho
 * não é cancelado, só deixa de ser esperado: use em consulta, nunca em escrita
 * que não possa se repetir.
 */
export async function withDeadline<T>({ work, ms }: { work: Promise<T>; ms: number }): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new DeadlineExceededError()), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
