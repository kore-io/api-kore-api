import { ReleaseCommissions } from './release-commissions.use-case';

describe('ReleaseCommissions (Comissões do indicador RN02 e RN09)', () => {
  const now = new Date('2026-09-09T07:00:00Z');
  const row = (id: string) => ({ id, referrerUserId: 'u1', weddingId: 'w1', amountCents: 100 });
  const notice = (id: string) => ({ userId: 'u1', weddingId: 'w1', groupKey: `commission:${id}` });
  const round = (id: string | null, skipped: string[]) => ({
    released: id ? [row(id)] : [],
    notices: id ? [notice(id)] : [],
    skipped,
  });

  function build(release: jest.Mock) {
    const released = jest.fn().mockResolvedValue(undefined);
    const useCase = new ReleaseCommissions({ release }, { released });
    return { useCase, released };
  }

  it('o ocupado por um instante libera na mesma rodada, com um aviso só para todas', async () => {
    const release = jest
      .fn()
      .mockResolvedValueOnce(round('c1', ['c2']))
      .mockResolvedValueOnce(round('c2', []));
    const { useCase, released } = build(release);
    expect(await useCase.execute({ now })).toEqual({ released: 2 });
    expect(release).toHaveBeenCalledTimes(2);
    expect(released).toHaveBeenCalledTimes(1);
    expect(released).toHaveBeenCalledWith({ items: [notice('c1'), notice('c2')] });
  });

  it('o que segue ocupado depois de 3 tentativas fica para a próxima rodada', async () => {
    const release = jest.fn().mockResolvedValue(round(null, ['c1']));
    const { useCase, released } = build(release);
    expect(await useCase.execute({ now })).toEqual({ released: 0 });
    // Só a última tentativa aceita liberar parte do que é de um mesmo indicador.
    expect(release.mock.calls.map(([args]: [{ partial: boolean }]) => args.partial)).toEqual([
      false,
      false,
      true,
    ]);
    expect(released).not.toHaveBeenCalled();
  });

  it('a tentativa que falha não cala o aviso do que já liberou', async () => {
    const release = jest
      .fn()
      .mockResolvedValueOnce(round('c1', ['c2']))
      .mockRejectedValueOnce(new Error('banco fora do ar'));
    const { useCase, released } = build(release);
    await expect(useCase.execute({ now })).rejects.toThrow('banco fora do ar');
    expect(released).toHaveBeenCalledWith({ items: [notice('c1')] });
  });
});
