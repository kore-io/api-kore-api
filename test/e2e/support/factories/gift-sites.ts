import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import { signedInUser } from '../harness/sessions';
import { seedWedding } from './weddings';

const APP_ORIGIN = 'http://localhost:5173';
const SITE_ORIGIN = process.env.SITE_URL ?? 'http://localhost:5174';

const ip = () => `198.51.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

/**
 * "Ana & Marcos" publicado, com as duas pessoas donas, a colaboradora, a chave
 * Pix ativa, uma cota na lista e grupos que entram pelo link, para informar
 * presentes pelas rotas do site. `at` é uma hora anterior à do relógio do teste.
 */
export async function giftSite({
  app,
  db,
  at,
}: {
  app: INestApplication;
  db: BackofficePrismaService;
  at: Date;
}) {
  const http = () => request(app.getHttpServer());
  const ana = await signedInUser({ app, name: 'Ana Beatriz Moreira' });
  const marcos = await signedInUser({ app, name: 'Marcos Rocha' });
  const juliana = await signedInUser({ app, name: 'Juliana Prado' });
  const { weddingId } = await seedWedding({
    db,
    ownerId: ana.userId,
    collaboratorIds: [juliana.userId],
  });
  await db.membership.create({ data: { userId: marcos.userId, weddingId, role: 'owner' } });
  const slug = `avisos-${randomUUID().slice(0, 8)}`;
  await db.wedding.update({
    where: { id: weddingId },
    data: {
      slug,
      status: 'published',
      publishedAt: at,
      publicationSource: 'courtesy',
      eventDate: new Date('2027-05-15T00:00:00Z'),
      endDate: new Date('2027-08-15T00:00:00Z'),
      timezone: 'America/Sao_Paulo',
    },
  });
  await db.section.updateMany({ where: { weddingId, type: 'gifts' }, data: { enabled: true } });
  await db.pixKey.create({
    data: {
      weddingId,
      keyType: 'email',
      kind: 'first',
      keyEncrypted: 'cifrado',
      keyHash: `hash-${randomUUID()}`,
      keyMasked: 'ana***@gmail.com',
      holderName: 'Ana Beatriz Moreira',
      city: 'Campinas',
      status: 'active',
      confirmedAt: at,
      activeFrom: at,
    },
  });
  const fund = await db.gift.create({
    data: {
      weddingId,
      kind: 'fund',
      title: 'Lua de mel',
      suggestedAmountsCents: [10_000],
      position: 1,
    },
  });

  /** Um grupo com o cookie do link, e o envio e o Desfazer dele. */
  const party = async (name: string, guestName: string) => {
    const created = await http()
      .post(`/v1/weddings/${weddingId}/parties`)
      .set('Cookie', ana.cookie)
      .set('Origin', APP_ORIGIN)
      .send({ name, guests: [{ name: guestName, ageGroup: 'adult' }] })
      .expect(201);
    const row = await db.party.findUniqueOrThrow({ where: { id: created.body.id } });
    const from = ip();
    const session = await http()
      .post(`/v1/sites/${slug}/party-session`)
      .set('Origin', SITE_ORIGIN)
      .set('X-Forwarded-For', from)
      .send({ token: row.linkToken })
      .expect(200);
    const cookie = ([] as string[]).concat(session.headers['set-cookie'])[0].split(';')[0];
    const guest = await db.guest.findFirstOrThrow({ where: { partyId: row.id } });
    const declare = ({
      amountCents = 50_000,
      message,
      key = randomUUID(),
    }: { amountCents?: number; message?: string; key?: string } = {}) =>
      http()
        .post(`/v1/sites/${slug}/gifts/${fund.id}/declarations`)
        .set('Origin', SITE_ORIGIN)
        .set('Cookie', cookie)
        .set('X-Forwarded-For', from)
        .set('Idempotency-Key', key)
        .send({ signedByGuestId: guest.id, amountCents, message });
    const withdraw = (id: string) =>
      http()
        .delete(`/v1/sites/${slug}/gift-declarations/${id}`)
        .set('Origin', SITE_ORIGIN)
        .set('Cookie', cookie)
        .set('X-Forwarded-For', from);
    return { id: row.id, guestId: guest.id, declare, withdraw };
  };

  return { ana, marcos, juliana, weddingId, slug, fund, party };
}
