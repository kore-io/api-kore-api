// Confere as migrations (card "CI-CD do api-kore-api"): aplica todas num banco
// vazio e compara o resultado com o schema.prisma. O que só existe em SQL manual
// e o Prisma enxerga (FK com SET NULL de uma coluna, FK DEFERRABLE, coluna gerada)
// fica declarado em prisma/manual-sql.expected.sql; qualquer outra diferença é
// schema.prisma mudado sem migration, ou o contrário. Policies, grants, CHECK,
// funções e índices parciais o Prisma não compara: quem os cobre são os e2e.
//
// Cria um banco próprio no servidor da DATABASE_MIGRATION_URL e o apaga no fim.
// "--update" regrava o arquivo esperado.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Client } from 'pg';

const ALLOWED_ENVS = ['local', 'test'];
const EXPECTED_FILE = 'prisma/manual-sql.expected.sql';
const EXPECTED_HEADER = `-- O que as migrations criam em SQL manual e o schema.prisma não expressa.
-- Gerado por "pnpm db:check-migrations --update"; não é aplicado em banco nenhum.
`;

async function main(): Promise<void> {
  const appEnv = process.env.APP_ENV ?? '';
  if (!ALLOWED_ENVS.includes(appEnv)) {
    throw new Error(`db:check-migrations só roda com APP_ENV local ou test (atual: "${appEnv}").`);
  }
  const url = new URL(process.env.DATABASE_MIGRATION_URL ?? '');
  url.pathname = '/postgres';
  const admin = new Client({ connectionString: url.toString() });
  await admin.connect();

  const database = `kore_check_migrations_${randomBytes(4).toString('hex')}`;
  try {
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(database)}`);
    url.pathname = `/${database}`;
    prisma({ args: ['migrate', 'deploy'], databaseUrl: url.toString() });
    const found = prisma({
      args: [
        'migrate',
        'diff',
        '--from-schema=prisma/schema.prisma',
        '--to-config-datasource',
        '--script',
      ],
      databaseUrl: url.toString(),
    });
    compare({ found: `${EXPECTED_HEADER}\n${found.trim()}\n` });
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(database)} WITH (FORCE)`);
    await admin.end();
  }
}

function prisma({ args, databaseUrl }: { args: string[]; databaseUrl: string }): string {
  return execFileSync('pnpm', ['exec', 'prisma', ...args], {
    encoding: 'utf8',
    env: { ...process.env, DATABASE_MIGRATION_URL: databaseUrl },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

function compare({ found }: { found: string }): void {
  if (process.argv.includes('--update')) {
    writeFileSync(EXPECTED_FILE, found);
    console.log(`${EXPECTED_FILE} regravado.`);
    return;
  }
  const expected = readFileSync(EXPECTED_FILE, 'utf8');
  if (found === expected) {
    console.log('Migrations aplicadas num banco vazio e iguais ao schema.prisma.');
    return;
  }
  const extra = statementsOnlyIn({ source: found, other: expected });
  const missing = statementsOnlyIn({ source: expected, other: found });
  throw new Error(
    [
      'As migrations e o schema.prisma não batem.',
      ...extra.map(
        (statement) => `\nDiferença nova (do schema.prisma para o banco):\n${statement}`,
      ),
      ...missing.map(
        (statement) => `\nDeclarado em ${EXPECTED_FILE} e não encontrado:\n${statement}`,
      ),
      '\nFaltou a migration ou a mudança no schema.prisma. Se for SQL manual que o Prisma',
      'não expressa, rode "pnpm db:check-migrations --update" e faça commit do arquivo.',
    ].join('\n'),
  );
}

function statementsOnlyIn({ source, other }: { source: string; other: string }): string[] {
  const known = new Set(other.split('\n\n').map((statement) => statement.trim()));
  return source
    .split('\n\n')
    .map((statement) => statement.trim())
    .filter((statement) => statement && !known.has(statement));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
