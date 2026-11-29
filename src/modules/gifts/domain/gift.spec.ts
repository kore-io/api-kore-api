import { giftValues, moveNeighbor } from './gift';

describe('Lista de presentes: o presente (RN01 e RN05)', () => {
  it('RN01 - o item guarda o valor; a cota ordena as sugestões', () => {
    expect(giftValues({ kind: 'item', amountCents: 45_000, suggestedAmountsCents: null })).toEqual({
      ok: true,
      values: { kind: 'item', amountCents: 45_000, suggestedAmountsCents: null },
    });
    expect(
      giftValues({
        kind: 'fund',
        amountCents: null,
        suggestedAmountsCents: [50_000, 10_000, 20_000],
      }),
    ).toMatchObject({ values: { suggestedAmountsCents: [10_000, 20_000, 50_000] } });
  });

  it.each([
    ['item sem valor', 'item', null, null, [['amountCents', 'IS_NOT_EMPTY']]],
    ['item com sugestões', 'item', 100, [100], [['suggestedAmountsCents', 'IS_EMPTY']]],
    ['cota sem sugestão', 'fund', null, [], [['suggestedAmountsCents', 'ARRAY_MIN_SIZE']]],
    ['cota com valor', 'fund', 100, [100], [['amountCents', 'IS_EMPTY']]],
  ] as const)('RN01 - %s é recusado', (_, kind, amountCents, suggestedAmountsCents, expected) => {
    const result = giftValues({ kind, amountCents, suggestedAmountsCents });

    expect(result.ok ? [] : result.issues.map((issue) => [issue.path, issue.code])).toEqual(
      expected,
    );
  });

  const gift = (id: string, closed = false) => ({ id, closedAt: closed ? new Date() : null });
  const listed = [gift('panelas'), gift('cafeteira', true), gift('lua'), gift('fondue')];

  it('RN05 - o vizinho é o aberto acima ou abaixo, pulando o encerrado', () => {
    expect(moveNeighbor({ listed, id: 'panelas', direction: 'down' })?.id).toBe('lua');
    expect(moveNeighbor({ listed, id: 'lua', direction: 'up' })?.id).toBe('panelas');
  });

  it('RN05 - no primeiro, no último e no encerrado, nada muda', () => {
    expect(moveNeighbor({ listed, id: 'panelas', direction: 'up' })).toBeNull();
    expect(moveNeighbor({ listed, id: 'fondue', direction: 'down' })).toBeNull();
    expect(moveNeighbor({ listed, id: 'cafeteira', direction: 'down' })).toBeNull();
  });
});
