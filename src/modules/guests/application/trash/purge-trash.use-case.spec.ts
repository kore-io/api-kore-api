import { PurgeTrash } from './purge-trash.use-case';
import { TrashSources } from './trash-sources';

describe('Expurgo da lixeira (Lixeira RN10 e RN11)', () => {
  it('RN11 - grava um registro por execução, com as contagens e o ator system', async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const counts = { parties: 1, guests: 4, tags: 2 };
    const sources = new TrashSources();
    sources.registerPurge({ source: { type: 'gift', purgeDue: jest.fn().mockResolvedValue(3) } });
    const useCase = new PurgeTrash(
      { purgeDue: jest.fn().mockResolvedValue({ ...counts }) },
      { record },
      sources,
    );
    const now = new Date('2026-12-07T06:00:00Z');

    await expect(useCase.execute({ now })).resolves.toEqual({ ...counts, gifts: 3 });
    expect(record).toHaveBeenCalledWith({
      entry: {
        action: 'guests.purged',
        actorKind: 'system',
        data: { ...counts, gifts: 3, now: now.toISOString() },
      },
    });
  });
});
