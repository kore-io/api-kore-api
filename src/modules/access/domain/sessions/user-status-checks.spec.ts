import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MODULES = join(__dirname, '../../..');

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

/**
 * Quem decide se a conta entra pergunta se ela está ativa, nunca se está
 * bloqueada: um status novo (a conta excluída) não passa por omissão
 * (Login RN11; Conta, 1º PR).
 */
describe('RN11 - o status da conta', () => {
  it('nenhum código compara o status do usuário com "blocked"', () => {
    const offenders = sources(MODULES).filter((path) =>
      /\b(userStatus|account\.status|user\.status)\s*[!=]==\s*'blocked'/.test(
        readFileSync(path, 'utf8'),
      ),
    );
    expect(offenders).toEqual([]);
  });
});
