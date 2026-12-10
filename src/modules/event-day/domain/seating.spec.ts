import {
  attentionReason,
  compareNames,
  seatingRefusal,
  seatingTotals,
  type SeatingGuestState,
} from './seating';

const guest = (over: Partial<SeatingGuestState> = {}): SeatingGuestState => ({
  rsvpStatus: 'confirmed',
  deletedAt: null,
  tableId: 'mesa',
  restoredAt: null,
  seatedAt: null,
  seatNoticeAckAt: null,
  ...over,
});
const day = (n: number) => new Date(Date.UTC(2026, 10, n));

describe('Mapa de mesas', () => {
  it('RN03 - ordem natural do nome, com o nome sem número no lugar alfabético', () => {
    expect(['Padrinhos', 'Mesa 10', 'Mesa 2', 'amigos'].sort(compareNames)).toEqual([
      'amigos',
      'Mesa 2',
      'Mesa 10',
      'Padrinhos',
    ]);
  });

  it('RN07 - sem mesa ninguém precisa de atenção', () => {
    expect(attentionReason(guest({ tableId: null, rsvpStatus: 'declined' }))).toBeNull();
  });

  it('RN07 - recusou, está na lixeira (que vale por cima) ou confirmado sem nada', () => {
    expect(attentionReason(guest({ rsvpStatus: 'declined' }))).toBe('declined');
    expect(attentionReason(guest({ rsvpStatus: 'declined', deletedAt: day(1) }))).toBe('trashed');
    expect(attentionReason(guest())).toBeNull();
  });

  it('RN07 (407(4)) - o aviso do restaurado sai ao sentar de novo ou no "Ok", só se for depois da restauração', () => {
    expect(attentionReason(guest({ restoredAt: day(5) }))).toBe('restored');
    expect(attentionReason(guest({ restoredAt: day(5), seatedAt: day(4) }))).toBe('restored');
    expect(attentionReason(guest({ restoredAt: day(5), seatedAt: day(6) }))).toBeNull();
    expect(attentionReason(guest({ restoredAt: day(5), seatNoticeAckAt: day(5) }))).toBeNull();
    // Restaurado de novo depois do "Ok": o aviso volta.
    expect(attentionReason(guest({ restoredAt: day(7), seatNoticeAckAt: day(6) }))).toBe(
      'restored',
    );
  });

  it('RN04 - o pendente senta; o recusado, o da lixeira e quem não existe, não', () => {
    expect(seatingRefusal(guest({ rsvpStatus: 'pending' }))).toBeNull();
    expect(seatingRefusal(guest({ rsvpStatus: 'declined' }))).toBe('declined');
    expect(seatingRefusal(guest({ deletedAt: day(1) }))).toBe('trashed');
    expect(seatingRefusal(undefined)).toBe('not_found');
  });

  it('RN06 - a mesa acima dos lugares não desconta das outras', () => {
    expect(
      seatingTotals({
        guests: [{ tableId: 'a' }, { tableId: null }, { tableId: 'b' }],
        tables: [
          { seats: 1, occupied: 3 },
          { seats: 8, occupied: 2 },
        ],
      }),
    ).toEqual({ seated: 2, unseated: 1, freeSeats: 6 });
  });
});
