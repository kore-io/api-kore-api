import { doorList, type DoorListGuest } from './door-list';

const guest = (name: string | null, party: string, table: string | null): DoorListGuest => ({
  name,
  partyId: party,
  party,
  table,
});

describe('Lista da portaria (Exportação RN13)', () => {
  it('RN13 - por nome em ordem alfabética, sem separar por acento nem caixa', () => {
    const { byName } = doorList({
      guests: [
        guest('Sandra', 'A', 'Mesa 4'),
        guest('érica', 'B', null),
        guest('Gabriel', 'C', null),
      ],
    });

    expect(byName.map(({ name }) => name)).toEqual(['érica', 'Gabriel', 'Sandra']);
  });

  it('RN13 e decisão 407(4) - as mesas em ordem natural e "Sem mesa" no fim', () => {
    const { byTable } = doorList({
      guests: [
        guest('Gabriel', 'A', null),
        guest('Ana', 'A', 'Mesa 10'),
        guest('Bia', 'B', 'Mesa 2'),
        guest('Caio', 'C', 'Padrinhos'),
        // Depois de "Sem mesa" no alfabeto, e ainda antes da seção.
        guest('Davi', 'C', 'Tios'),
      ],
    });

    expect(byTable.map(({ title }) => title)).toEqual([
      'Mesa 2',
      'Mesa 10',
      'Padrinhos',
      'Tios',
      'Sem mesa',
    ]);
    expect(byTable.at(-1)?.rows).toEqual([{ name: 'Gabriel', party: 'A', table: 'Sem mesa' }]);
  });

  it('RN13 e decisão 407(4) - a vaga sem nome sai como "Acompanhante" no grupo, nas duas partes', () => {
    const list = doorList({
      guests: [guest('Sandra', 'Família Nunes', 'Mesa 4'), guest(null, 'Família Nunes', 'Mesa 4')],
    });
    const plusOne = { name: 'Acompanhante', party: 'Família Nunes', table: 'Mesa 4' };

    expect(list.byName).toContainEqual(plusOne);
    expect(list.byTable[0].rows).toContainEqual(plusOne);
  });

  it('RN13 - sem ninguém sem mesa, não há a seção "Sem mesa"', () => {
    const { byTable } = doorList({ guests: [guest('Ana', 'A', 'Mesa 1')] });

    expect(byTable.map(({ title }) => title)).toEqual(['Mesa 1']);
  });
});
