import { deletionSourceOf } from './wedding-lifecycle';

describe('deletionSource (Conta RN09; contrato C10)', () => {
  const scheduled = new Date('2027-03-18T00:00:00Z');

  it('RN09 - a exclusão da conta, a do casal e nenhuma', () => {
    expect(
      deletionSourceOf({
        wedding: { deletionScheduledFor: scheduled, accountDeletionRequestId: 'r1' },
      }),
    ).toBe('account');
    expect(
      deletionSourceOf({
        wedding: { deletionScheduledFor: scheduled, accountDeletionRequestId: null },
      }),
    ).toBe('wedding');
    expect(
      deletionSourceOf({ wedding: { deletionScheduledFor: null, accountDeletionRequestId: null } }),
    ).toBeNull();
  });
});
