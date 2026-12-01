import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { createTestApp } from '../support/harness/create-test-app';
import { seedWedding } from '../support/factories/weddings';
import { signedInUser } from '../support/harness/sessions';
import type { INestApplication } from '@nestjs/common';

/** O trecho da migration que preenche os casamentos que já existiam. */
const MIGRATION = readFileSync(
  resolve(__dirname, '../../../prisma/migrations/20270107000000_f7_gifts_section/migration.sql'),
  'utf8',
);
const BACKFILL = MIGRATION.slice(MIGRATION.indexOf('WITH added AS'));

/**
 * A seção Presentes nos casamentos que já existiam (Seções RN01 e `gifts` na F7;
 * decisão 375, D5): só a que falta, desligada (o site publicado não muda), com o
 * conteúdo pt-BR vazio; a lápide fica de fora. O trecho rodado é o da migration.
 */
describe('Migration da seção Presentes: os casamentos que já existiam (banco real)', () => {
  let app: INestApplication;
  let db: BackofficePrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(BackofficePrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  const gifts = (weddingId: string) =>
    db.section.findMany({
      where: { weddingId, type: 'gifts' },
      include: { contents: true },
    });

  async function oldWedding() {
    const ana = await signedInUser({ app });
    const { weddingId } = await seedWedding({ db, ownerId: ana.userId });
    // Como era antes da F7: sem a linha da seção.
    await db.sectionContent.deleteMany({ where: { weddingId, section: { type: 'gifts' } } });
    await db.section.deleteMany({ where: { weddingId, type: 'gifts' } });
    return weddingId;
  }

  it('Seções RN01 - o casamento antigo ganha a seção desligada, depois da FAQ, com o conteúdo vazio; o que já tinha não muda; a lápide fica sem; rodar de novo não duplica', async () => {
    const old = await oldWedding();
    const current = (await signedInUser({ app })).userId;
    const { weddingId: modern } = await seedWedding({ db, ownerId: current });
    const [kept] = await gifts(modern);
    await db.section.update({ where: { id: kept.id }, data: { enabled: true } });
    const tombstone = await oldWedding();
    await db.wedding.update({
      where: { id: tombstone },
      data: { status: 'purged', purgedAt: new Date('2026-09-01T00:00:00Z') },
    });
    const faq = await db.section.findFirstOrThrow({ where: { weddingId: old, type: 'faq' } });

    await db.$executeRawUnsafe(BACKFILL);
    await db.$executeRawUnsafe(BACKFILL);

    const [added, ...extra] = await gifts(old);
    expect(extra).toEqual([]);
    expect(added).toMatchObject({ enabled: false, position: 8, title: 'Presentes' });
    expect(added.position).toBeGreaterThan(faq.position);
    expect(added.contents.map((content) => [content.locale, content.content])).toEqual([
      ['pt-BR', {}],
    ]);
    // O que já tinha a seção, ligada, continua igual.
    expect(await gifts(modern)).toEqual([expect.objectContaining({ id: kept.id, enabled: true })]);
    expect(await gifts(tombstone)).toEqual([]);
  });
});
