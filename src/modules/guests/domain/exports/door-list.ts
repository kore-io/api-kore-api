/**
 * A "Lista da portaria" (Exportação RN13; Check-in RN14; decisões 406(12) e
 * 407(4)): a contingência da porta, em duas partes, por nome e por mesa. Os
 * textos são os da Pena.
 */
export const DOOR_LIST_TEXTS = {
  title: 'Lista da portaria',
  byName: 'Por nome',
  byTable: 'Por mesa',
  noTable: 'Sem mesa',
  plusOne: 'Acompanhante',
  columns: ['Nome', 'Grupo', 'Mesa', 'Chegou'],
  discard:
    'Esta lista tem dados dos convidados. Depois da festa, apague o arquivo e jogue fora as cópias impressas.',
} as const;

/** Um confirmado ou pendente; o nome é nulo na vaga de acompanhante. */
export interface DoorListGuest {
  name: string | null;
  partyId: string;
  party: string;
  /** O nome da mesa, ou null sem mesa. */
  table: string | null;
}

export interface DoorListRow {
  name: string;
  party: string;
  table: string;
}

export interface DoorList {
  byName: DoorListRow[];
  /** As mesas em ordem natural e, no fim, "Sem mesa". Só as que têm alguém. */
  byTable: { title: string; rows: DoorListRow[] }[];
}

/** "Mesa 2" antes de "Mesa 10", sem separar por acento nem caixa. */
const natural = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

/**
 * `guests` vem na ordem da exportação (por grupo e na ordem do grupo, RN03), que
 * é a ordem dentro de cada mesa e o desempate da parte por nome.
 */
export function doorList({ guests }: { guests: readonly DoorListGuest[] }): DoorList {
  const rows = guests.map(({ name, party, table }) => ({
    name: name ?? DOOR_LIST_TEXTS.plusOne,
    party,
    table: table ?? DOOR_LIST_TEXTS.noTable,
  }));
  const tables = [...new Set(guests.flatMap(({ table }) => (table ? [table] : [])))].sort(
    natural.compare,
  );
  const seatedAt = (table: string | null) =>
    rows.filter((_, index) => guests[index].table === table);
  const noTable = seatedAt(null);
  return {
    byName: [...rows].sort((left, right) => natural.compare(left.name, right.name)),
    byTable: [
      ...tables.map((table) => ({ title: table, rows: seatedAt(table) })),
      ...(noTable.length ? [{ title: DOOR_LIST_TEXTS.noTable, rows: noTable }] : []),
    ],
  };
}
