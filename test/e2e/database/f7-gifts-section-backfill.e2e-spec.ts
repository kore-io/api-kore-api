import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { createTestApp } from '../support/harness/create-test-app';
import { signedInUser } from '../support/harness/sessions';
import { seedWedding } from '../support/factories/weddings';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';

/** O preenchimento da migration: do WITH até o fim do arquivo. */
const MIGRATION = readFileSync(
  resolve(__dirname, '../../../prisma/migrations/20270107000000_f7_gifts_section/migration.sql'),
  'utf8',
);
const BACKFILL = MIGRATION.slice(MIGRATION.indexOf('WITH added AS'));

/**
 * A seção Presentes nos casamentos que já existiam (Lista de presentes RN08;
 * decisão 375, D5): o comando da migration, rodado numa transação desfeita.
 */
describe('Migration da F7: a seção Presentes nos casamentos que já existem (banco real)', () => {
  it('RN08 - quem não tem ganha a seção desligada, depois da FAQ, com o conteúdo vazio; quem tem não duplica', async () => {
    const app = await createTestApp();
    const db = app.get(BackofficePrismaService);
    const ana = await signedInUser({ app });
    const { weddingId: before } = await seedWedding({ db, ownerId: ana.userId });
    const bia = await signedInUser({ app });
    const { weddingId: after } = await seedWedding({ db, ownerId: bia.userId });
    await app.close();
    const owner = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await owner.connect();
    const sections = async (weddingId: string) =>
      (
        await owner.query<Record<string, unknown>>(
          `SELECT s.position, s.enabled, s.title, c.locale, c.content
           FROM sections s JOIN section_contents c ON c.section_id = s.id
           WHERE s.wedding_id = $1 AND s.type = 'gifts'`,
          [weddingId],
        )
      ).rows;
    try {
      await owner.query('BEGIN');
      // Como um casamento anterior à F7.
      await owner.query(`DELETE FROM sections WHERE wedding_id = $1 AND type = 'gifts'`, [before]);
      expect(await sections(before)).toEqual([]);

      await owner.query(BACKFILL);

      const added = {
        position: 8,
        enabled: false,
        title: 'Presentes',
        locale: 'pt-BR',
        content: {},
      };
      expect(await sections(before)).toEqual([added]);
      expect(await sections(after)).toEqual([added]);
    } finally {
      await owner.query('ROLLBACK');
      await owner.end();
    }
  });
});
