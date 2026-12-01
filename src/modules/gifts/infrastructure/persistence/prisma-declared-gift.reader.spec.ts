import type { TenantTransaction } from '@/shared/database/tenant-transaction';
import { PrismaDeclaredGiftReader } from './prisma-declared-gift.reader';

const createdAt = new Date('2026-09-27T22:00:00Z');
const row = (id: string) => ({ id, giftId: 'g', giftTitle: 'Cota', partyId: null, createdAt });
const details = (id: string) => ({ id, amountCents: 100, message: null, signedByGuestId: null });

/** As duas leituras, com um aviso apagado entre elas. */
function reader() {
  const declaredGift = {
    findMany: jest
      .fn()
      .mockResolvedValueOnce([row('a'), row('b')])
      .mockResolvedValueOnce([details('b')]),
  };
  const empty = { findMany: jest.fn().mockResolvedValue([]) };
  const tx = {
    declaredGift,
    party: empty,
    guest: empty,
    $queryRaw: jest.fn().mockResolvedValue([details('b')]),
  };
  return new PrismaDeclaredGiftReader({ client: () => tx } as unknown as TenantTransaction);
}

const input = { weddingId: 'w', hidden: false, giftId: null, after: null, limit: null };

describe('A leitura dos informados (Presentes informados RN06 e RN13)', () => {
  it.each(['member', 'support_admin'] as const)(
    'RN13 - %s: o aviso apagado entre as duas leituras sai, em vez de vir sem os detalhes',
    async (access) => {
      const rows = await reader().list({ ...input, details: access });

      expect(rows.map((item) => [item.id, item.details?.amountCents])).toEqual([['b', 100]]);
    },
  );

  it('RN08 - sem os detalhes, todos os avisos, sem nenhum deles', async () => {
    const rows = await reader().list({ ...input, details: 'none' });

    expect(rows.map((item) => [item.id, item.details])).toEqual([
      ['a', null],
      ['b', null],
    ]);
  });
});
