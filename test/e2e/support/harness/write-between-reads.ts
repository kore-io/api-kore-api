import { Client } from 'pg';

type Query = (this: Client, ...args: unknown[]) => unknown;

const textOf = (config: unknown): string =>
  typeof config === 'string' ? config : ((config as { text?: string } | null)?.text ?? '');

/**
 * Grava entre duas leituras da mesma resposta: segura a primeira consulta que casa com
 * `before` e só a deixa ir ao banco depois de `write` terminar. Fica no driver, e não no
 * código da leitura, para valer seja qual for o jeito de ler.
 */
export async function writeBetweenReads<T>({
  before,
  write,
  read,
}: {
  before: RegExp;
  write: () => Promise<unknown>;
  read: () => Promise<T>;
}): Promise<T> {
  const prototype = Client.prototype as unknown as { query: Query };
  const original = prototype.query;
  let written = false;
  prototype.query = function (this: Client, ...args: unknown[]) {
    if (written || !before.test(textOf(args[0]))) return original.apply(this, args);
    written = true;
    return write().then(() => original.apply(this, args));
  };
  try {
    const result = await read();
    if (!written) throw new Error(`Nenhuma consulta casou com ${before}.`);
    return result;
  } finally {
    prototype.query = original;
  }
}
